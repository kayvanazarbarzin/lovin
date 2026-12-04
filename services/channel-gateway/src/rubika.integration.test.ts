// @integration — T-205 on a migrated database with a local Rubika Bot API stand-in: AT-04 for Rubika
// (a send stores the real receipt once per client_msg_id; a channel post → `manual_handoff`), the
// webhook guards Rubika allows (secret path, optional source allowlist, replay window, dedupe) and
// polling with a saved cursor producing the same rows as the webhook.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { pollRubika, REPLAY_WINDOW_S, sendBot, webhookServer, type BotSend } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const hook = { id: randomUUID(), alias: randomBytes(32).toString('base64url') };
const poller = { id: randomUUID(), alias: randomBytes(32).toString('base64url') };
const token = randomBytes(24).toString('hex');
const kek = kekFromBytes(randomBytes(32));
const verified = { supported: true, verified_at: '2026-12-01T00:00:00Z' };
const calls: { method: string; body: Record<string, unknown> }[] = [];
let pending: object[] = [];
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let rubika: Server;
let rubikaUrl: string;

/** Rubika stand-in: `{status:'OK', data}`; getUpdates hands out `pending` once per offset. */
function answer(method: string, body: Record<string, unknown>): unknown {
  if (method === 'getMe') return { bot: { bot_id: 'b0lavin' } };
  if (method === 'sendMessage') return { message_id: String(8000 + calls.length) };
  if (method !== 'getUpdates') return {};
  if (body['offset_id'] === 'cursor-1') return { updates: [], next_offset_id: 'cursor-1' };
  return { updates: pending, next_offset_id: 'cursor-1' };
}

async function startRubika() {
  rubika = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString()));
    request.on('end', () => {
      const [, path, method = ''] = /^\/([^/]+)\/(\w+)$/.exec(request.url ?? '') ?? [];
      const body = JSON.parse(text || '{}') as Record<string, unknown>;
      calls.push({ method, body });
      const status = path === token ? 'OK' : 'INVALID_ACCESS';
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ status, data: answer(method, body) }));
    });
  });
  await new Promise<void>((done) => rubika.listen(0, '127.0.0.1', done));
  rubikaUrl = `http://127.0.0.1:${(rubika.address() as AddressInfo).port}`;
}

async function addAccount(account: { id: string; alias: string }, mode: string) {
  const name = `chnl.rubika.${account.id}`;
  await storeSecret(pool, kek, { tenantId: tenant, name }, token);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref, mode,
                               status, capabilities)
     SELECT $1, $2, 'rubika', $3, 'Rubika', id, $5, 'active', $6 FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = $4`,
    [account.id, tenant, account.alias, name, mode, JSON.stringify({ text: verified })],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'rb', 'Rubika')", [
    tenant,
  ]);
  await addAccount(hook, 'webhook');
  await addAccount(poller, 'polling');
  await startRubika();
  app = webhookServer({ pool, kek });
});

afterAll(async () => {
  rubika?.close();
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

const deps = () => ({ pool, kek, baseUrls: { rubika: rubikaUrl } });
const request = (extra: Partial<BotSend> = {}): BotSend => ({
  channel: 'rubika',
  account_id: hook.id,
  chat_id: 'b0CustomerChat01',
  text: 'سلام از لاوین',
  client_msg_id: randomUUID(),
  ...extra,
});
const sends = () => calls.filter((call) => call.method === 'sendMessage').length;

function update(messageId: string, ageSeconds = 0) {
  return {
    type: 'NewMessage',
    chat_id: 'b0CustomerChat01',
    new_message: {
      message_id: messageId,
      text: 'سفارشم کجاست؟',
      time: String(Math.floor(Date.now() / 1000) - ageSeconds),
      sender_id: 'u0Customer01',
    },
  };
}

/** The same update reaches one account by webhook and the other by polling. */
const first = update('m1');

const post = (alias: string, body: unknown, remoteAddress = '127.0.0.1') =>
  app.inject({
    method: 'POST',
    url: `/api/v1/channels/rubika/webhook/${alias}`,
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify(body),
    remoteAddress,
  });

async function rows(accountId: string) {
  const { rows: found } = await pool.query(
    `SELECT external_message_id, author_type, author_id, body, attachments, created_at, direction
       FROM chnl.message WHERE account_id = $1 AND direction = 'in' ORDER BY external_message_id`,
    [accountId],
  );
  return found;
}

describe('AT-04 for Rubika: outbound', () => {
  it('a send stores the real receipt once per client_msg_id; a channel post → manual_handoff', async () => {
    const send = request();
    const before = sends();
    expect(await sendBot(deps(), send)).toBe('sent');
    expect(await sendBot(deps(), send)).toBe('duplicate');
    expect(sends()).toBe(before + 1);
    const { rows: receipts } = await pool.query<{ status: string; provider_ref: string }>(
      `SELECT r.status, r.provider_ref FROM chnl.delivery_receipt r JOIN chnl.message m
          ON m.id = r.message_id WHERE m.client_msg_id = $1 ORDER BY r.id`,
      [send.client_msg_id],
    );
    expect(receipts.map((row) => row.status)).toEqual(['queued', 'sent']);
    expect(receipts[1]?.provider_ref).toMatch(/^80\d\d$/);

    const post = request({ chat_id: 'c0LavinChannel01', target: 'channel' });
    expect(await sendBot(deps(), post)).toBe('manual_handoff');
    expect(sends()).toBe(before + 1);
  });
});

describe('Rubika webhook guards', () => {
  it('fresh update stored once; replay outside the window and unknown alias change nothing', async () => {
    expect((await post(hook.alias, { update: first })).statusCode).toBe(200);
    const again = await post(hook.alias, { update: first });
    expect(again.json()).toMatchObject({ duplicate: true });
    const old = await post(hook.alias, { update: update('m2', REPLAY_WINDOW_S + 60) });
    expect(old.json()).toMatchObject({ ignored: true });
    expect(
      (await post(randomBytes(32).toString('base64url'), { update: update('m3') })).statusCode,
    ).toBe(404);
    expect((await post(hook.alias, { nonsense: true })).statusCode).toBe(400);
    expect((await rows(hook.id)).map((row) => row.external_message_id)).toEqual([
      'b0CustomerChat01:m1',
    ]);
  });

  it('the optional source allowlist refuses other addresses before the body is read', async () => {
    await pool.query("UPDATE chnl.account SET inbound_allowlist = '{10.20.0.0/16}' WHERE id = $1", [
      hook.id,
    ]);
    expect((await post(hook.alias, { update: update('m4') })).statusCode).toBe(401);
    expect((await post(hook.alias, { update: update('m4') }, '10.20.3.4')).statusCode).toBe(200);
    await pool.query('UPDATE chnl.account SET inbound_allowlist = NULL WHERE id = $1', [hook.id]);
  });
});

describe('Rubika polling', () => {
  it('produces the same rows as the webhook; the cursor is saved and a re-read adds nothing', async () => {
    pending = [first];
    // the webhook account in webhook mode is not polled
    expect(await pollRubika(deps())).toBe(1);
    const { rows: cursor } = await pool.query<{ poll_offset: string }>(
      'SELECT poll_offset FROM chnl.account WHERE id = $1',
      [poller.id],
    );
    expect(cursor[0]?.poll_offset).toBe('cursor-1');
    expect(await pollRubika(deps())).toBe(0);
    // crash before the cursor was saved: the same batch again → no new rows
    await pool.query('UPDATE chnl.account SET poll_offset = NULL WHERE id = $1', [poller.id]);
    expect(await pollRubika(deps())).toBe(0);

    const viaWebhook = (await rows(hook.id)).find((row) => row.external_message_id.endsWith(':m1'));
    const viaPolling = await rows(poller.id);
    expect(viaPolling).toHaveLength(1);
    expect(viaPolling[0]).toEqual(viaWebhook);
  });
});
