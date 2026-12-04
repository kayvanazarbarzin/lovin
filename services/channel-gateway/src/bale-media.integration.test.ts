// @integration — T-204 on a migrated database, SeaweedFS and a local Bale Bot API stand-in:
// AT-13 (a sender process killed mid-send → at most one Bot API call per client_msg_id, the send is
// marked `stuck` for a person, never re-sent automatically), AT-04 for Bale (unverified channel post
// → `manual_handoff`; verified by the admin-bot check → real receipt), and media in/out through
// packages/files with the tenant upload policy.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { objectStore, type ObjectStore } from '@lavin/files';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startSeaweed,
  withClient,
  type LavinDatabase,
  type StartedSeaweed,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import {
  fetchInboundMedia,
  listStuckSends,
  markStuckSends,
  receiveUpdate,
  sendBot,
  testConnection,
  type BotSend,
} from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const account = randomUUID();
const token = `${randomBytes(4).readUInt32BE()}:${randomBytes(20).toString('hex')}`;
const kekBytes = randomBytes(32);
const kek = kekFromBytes(kekBytes);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const verified = { supported: true, verified_at: '2026-12-01T00:00:00Z' };
const calls: string[] = [];
let database: LavinDatabase;
let seaweed: StartedSeaweed;
let store: ObjectStore;
let pool: pg.Pool;
let bale: Server;
let baleUrl: string;

/** Bale stand-in: chat `9999` never answers (the sender dies first); channel `@lavin_news` has the
 * bot as admin, any other channel as a plain member; files are served from /file/bot<token>/
 * (`files/exe` is not an image). */
function answer(url: string, body: string): unknown {
  const params = (body.startsWith('{') ? JSON.parse(body) : {}) as Record<string, unknown>;
  if (url.endsWith('/getMe')) return { id: 55 };
  if (url.endsWith('/getChatMember'))
    return { status: params['chat_id'] === '@lavin_news' ? 'administrator' : 'member' };
  if (url.endsWith('/getFile'))
    return { file_id: params['file_id'], file_path: `files/${String(params['file_id'])}` };
  return { message_id: 300 + calls.length };
}

async function startBale() {
  bale = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('latin1')));
    request.on('end', () => {
      const url = request.url?.replace(token, '<token>') ?? '';
      calls.push(url);
      if (body.includes('"chat_id":"9999"')) return; // keeps the request open
      if (url.startsWith('/file/'))
        return response.end(url.endsWith('/exe') ? Buffer.from('MZ\x90\x00') : JPEG);
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ok: true, result: answer(url, body) }));
    });
  });
  await new Promise<void>((done) => bale.listen(0, '127.0.0.1', done));
  baleUrl = `http://127.0.0.1:${(bale.address() as AddressInfo).port}`;
}

const deps = () => ({ pool, kek, store, baseUrls: { bale: baleUrl } });
const request = (extra: Partial<BotSend> = {}): BotSend => ({
  channel: 'bale',
  account_id: account,
  chat_id: '4242',
  text: 'سلام',
  client_msg_id: randomUUID(),
  ...extra,
});
const sends = (method: string) => calls.filter((call) => call.endsWith(`/${method}`)).length;

async function setCapabilities(capabilities: object) {
  await pool.query('UPDATE chnl.account SET capabilities = $2 WHERE id = $1', [
    account,
    JSON.stringify(capabilities),
  ]);
}

async function receipts(clientMsgId: string) {
  const { rows } = await pool.query<{ status: string; provider_ref: string | null }>(
    `SELECT r.status, r.provider_ref FROM chnl.delivery_receipt r
       JOIN chnl.message m ON m.id = r.message_id WHERE m.client_msg_id = $1 ORDER BY r.id`,
    [clientMsgId],
  );
  return rows;
}

beforeAll(async () => {
  [database, seaweed] = await Promise.all([startLavinDatabase(), startSeaweed()]);
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 8 });
  store = objectStore({ ...seaweed, bucket: 'lavin' });
  await store.ensureBucket();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bm', 'Bale')", [tenant]);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.bale_token' }, token);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref, status)
     SELECT $1, $2, 'bale', $3, 'Bale', id, 'active' FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = 'chnl.bale_token'`,
    [account, tenant, randomBytes(32).toString('base64url')],
  );
  await setCapabilities({ text: verified, media: verified });
  await startBale();
});

afterAll(async () => {
  bale?.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), seaweed?.stop()]);
});

function startChild(send: BotSend): ChildProcess {
  const script = fileURLToPath(new URL('./test-support/send-child.ts', import.meta.url));
  const input = {
    database: database.app,
    kek: kekBytes.toString('base64'),
    baseUrl: baleUrl,
    request: send,
  };
  return spawn(process.execPath, [script], {
    env: { ...process.env, SEND_CHILD: JSON.stringify(input) },
    stdio: 'ignore',
  });
}

async function until(check: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 50));
  }
}

describe('AT-13: sender killed mid-send', () => {
  it('restart → no second Bot API call; past the timeout the send is listed as stuck', async () => {
    const send = request({ chat_id: '9999' });
    const before = sends('sendMessage');
    const child = startChild(send);
    await until(() => sends('sendMessage') === before + 1);
    child.kill('SIGKILL');
    await new Promise((done) => child.once('exit', done));
    // the restarted worker gets the same request again
    expect(await sendBot(deps(), send)).toBe('duplicate');
    expect(sends('sendMessage')).toBe(before + 1);
    expect((await receipts(send.client_msg_id)).map((row) => row.status)).toEqual(['queued']);

    expect(await markStuckSends(pool, 0)).toBe(1);
    const stuck = await listStuckSends(pool, tenant);
    expect(stuck.map((row) => row.client_msg_id)).toEqual([send.client_msg_id]);
    expect(await sendBot(deps(), send)).toBe('duplicate');
    expect(sends('sendMessage')).toBe(before + 1);
    expect(await markStuckSends(pool, 0)).toBe(0);
  });
});

describe('AT-04: Bale channel posts', () => {
  it('unverified → manual_handoff without a call; verified by the admin check → real receipt', async () => {
    const post = request({ chat_id: '@lavin_news', target: 'channel' });
    const before = sends('sendMessage');
    expect(await sendBot(deps(), post)).toBe('manual_handoff');
    expect(sends('sendMessage')).toBe(before);
    expect((await receipts(post.client_msg_id)).at(-1)?.status).toBe('manual_handoff');

    const member = await testConnection({
      provider: 'bale',
      credential: token,
      channel: '@other_news',
      baseUrl: baleUrl,
    });
    expect(member.capabilities['channel_post']?.verified_at).toBeNull();
    const admin = await testConnection({
      provider: 'bale',
      credential: token,
      channel: '@lavin_news',
      baseUrl: baleUrl,
    });
    expect(admin.checks.find((check) => check.name === 'channel_post')?.ok).toBe(true);
    const channelPost = admin.capabilities['channel_post'];
    expect(channelPost?.verified_at).toBeTruthy();
    await setCapabilities({ text: verified, media: verified, channel_post: channelPost });

    const next = request({ chat_id: '@lavin_news', target: 'channel' });
    expect(await sendBot(deps(), next)).toBe('sent');
    const last = (await receipts(next.client_msg_id)).at(-1);
    expect(last?.status).toBe('sent');
    expect(Number(last?.provider_ref)).toBeGreaterThan(300);
  });
});

/** Stores one inbound Bale message; returns a reader for its attachments. */
async function inbound(messageId: number, message: object) {
  const update = {
    update_id: messageId,
    message: { message_id: messageId, date: 1_780_000_000, chat: { id: 4242, type: 'private' } },
  };
  Object.assign(update.message, message);
  await receiveUpdate(pool, { id: account, tenantId: tenant, provider: 'bale' }, update);
  return async () => {
    const { rows } = await pool.query<{ attachments: Record<string, unknown>[] }>(
      'SELECT attachments FROM chnl.message WHERE account_id = $1 AND external_message_id = $2',
      [account, `4242:${messageId}`],
    );
    return rows[0]?.attachments ?? [];
  };
}

describe('media through packages/files', () => {
  it('inbound photo is stored by signature; a document that is not what it claims is refused', async () => {
    const photo = await inbound(901, { photo: [{ file_id: 'pic', file_size: JPEG.length }] });
    const fake = await inbound(902, {
      document: { file_id: 'exe', file_name: 'a.jpg', mime_type: 'image/jpeg', file_size: 4 },
    });
    const media = { pool, kek, store, clamd: null, baseUrls: { bale: baleUrl } };
    expect(await fetchInboundMedia(media)).toBe(2);
    const [stored] = await photo();
    expect(stored).toMatchObject({ file_type: 'jpeg' });
    expect(String(stored?.['object_key'])).toMatch(new RegExp(`^${tenant}/chnl/`));
    expect((await store.get(String(stored?.['object_key']))).equals(JPEG)).toBe(true);
    expect((await fake())[0]).toMatchObject({ rejected: 'type_not_allowed' });
    expect(await fetchInboundMedia(media)).toBe(0);
  });

  it('outbound attachment goes as sendDocument; a key of another tenant is refused', async () => {
    const pdf = Buffer.from('%PDF-1.4 lavin test');
    await store.put(`${tenant}/files/offer.pdf`, pdf, 'application/pdf');
    const attachment = {
      object_key: `${tenant}/files/offer.pdf`,
      name: 'offer.pdf',
      content_type: 'application/pdf',
    };
    const before = sends('sendDocument');
    expect(await sendBot(deps(), request({ attachment }))).toBe('sent');
    expect(sends('sendDocument')).toBe(before + 1);
    const foreign = { ...attachment, object_key: `${randomUUID()}/files/offer.pdf` };
    expect(await sendBot(deps(), request({ attachment: foreign }))).toBe('unsupported');
    expect(sends('sendDocument')).toBe(before + 1);
  });
});
