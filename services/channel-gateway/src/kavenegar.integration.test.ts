// @integration — T-531 on a migrated database with a local Kavenegar stand-in built from its REST
// documentation: one SMS per client_msg_id (and per `localid` when a send is retried after a crash),
// capability refusals without a provider call, inbound polling stored once with one event also when
// two passes race, recovery of a batch Kavenegar already marked read, inactive accounts never
// polled, health and the connection test — and the API key in no error, receipt or detail.
import { randomBytes, randomUUID } from 'node:crypto';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startKavenegar,
  startLavinDatabase,
  withClient,
  type KavenegarStandIn,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import {
  checkChannelHealth,
  kavenegarConnector,
  loadKavenegarAccount,
  localIdOf,
  pollKavenegar,
  sendBot,
  testConnection,
  type BotSend,
} from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const apiKey = randomBytes(24).toString('hex');
const kek = kekFromBytes(randomBytes(32));
const verified = { supported: true, verified_at: '2026-12-16T00:00:00Z' };
const sms = { id: randomUUID(), line: '2000660110' };
const off = { id: randomUUID(), line: '3000111222' };
let database: LavinDatabase;
let pool: pg.Pool;
let kavenegar: KavenegarStandIn;

async function addAccount(account: { id: string; line: string }, status: string) {
  const name = `chnl.kavenegar.${account.id}`;
  const credential = JSON.stringify({ api_key: apiKey, line_number: account.line });
  await storeSecret(pool, kek, { tenantId: tenant, name }, credential);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref, mode,
                               status, capabilities)
     SELECT $1, $2, 'kavenegar', $3, 'SMS', id, 'polling', $5, $6 FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = $4`,
    [
      account.id,
      tenant,
      randomBytes(32).toString('base64url'),
      name,
      status,
      JSON.stringify({ text: verified, polling: verified }),
    ],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'kv', 'SMS')", [tenant]);
  await addAccount(sms, 'active');
  await addAccount(off, 'disabled');
  kavenegar = await startKavenegar(apiKey);
});

afterAll(async () => {
  await kavenegar?.close();
  await pool?.end();
  await database?.container.stop();
});

const deps = () => ({ pool, kek, baseUrls: { kavenegar: kavenegar.url } });
const request = (extra: Partial<BotSend> = {}): BotSend => ({
  channel: 'kavenegar',
  account_id: sms.id,
  chat_id: '+989121234567',
  text: 'سفارش شما ارسال شد.',
  client_msg_id: randomUUID(),
  ...extra,
});
const sendCalls = () => kavenegar.calls.filter((call) => call.method === 'sms/send.json').length;
const count = async (sql: string, values: unknown[] = []) =>
  (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values)).rows[0]?.n;
const received = (externalId: string) =>
  count(
    `chnl.message m JOIN evnt.outbox o ON o.aggregate_id = m.id
      WHERE o.event_type = 'message.received.v1' AND m.external_message_id = $1`,
    [externalId],
  );
const marker = async () =>
  (await pool.query('SELECT poll_offset FROM chnl.account WHERE id = $1', [sms.id])).rows[0]
    ?.poll_offset;

function inbound(messageid: number, sender: string, read = false, line = sms.line) {
  const date = Math.floor(Date.now() / 1000);
  kavenegar.inbox.push({ messageid, message: 'کی می‌رسد؟', sender, receptor: line, date, read });
}

describe('Kavenegar outbound (ADR-005 §Channel 4)', () => {
  it('sends one SMS per client_msg_id from the line; a retried localid sends nothing new', async () => {
    const send = request();
    const before = kavenegar.sent.length;
    expect(await sendBot(deps(), send)).toBe('sent');
    expect(await sendBot(deps(), send)).toBe('duplicate');
    expect(kavenegar.sent).toHaveLength(before + 1);
    expect(kavenegar.sent.at(-1)?.params).toEqual({
      receptor: '+989121234567',
      sender: sms.line,
      message: 'سفارش شما ارسال شد.',
      localid: String(localIdOf(send.client_msg_id)),
    });
    const { rows } = await pool.query<{ status: string; provider_ref: string | null }>(
      `SELECT r.status, r.provider_ref FROM chnl.delivery_receipt r JOIN chnl.message m
          ON m.id = r.message_id WHERE m.client_msg_id = $1 ORDER BY r.id`,
      [send.client_msg_id],
    );
    expect(rows.map((row) => row.status)).toEqual(['queued', 'sent']);
    // A crash after Kavenegar took the SMS: the retry carries the same localid → the first record.
    const account = await loadKavenegarAccount({ ...deps(), baseUrl: kavenegar.url }, sms.id);
    const retry = { to: '+989121234567', text: 'x', clientMsgId: send.client_msg_id };
    expect((await account?.connector.sendText(retry))?.providerRef).toBe(rows[1]?.provider_ref);
    expect(kavenegar.sent).toHaveLength(before + 1);
  });

  it('refuses media, channel posts and non-E.164 chat ids without calling Kavenegar', async () => {
    const before = sendCalls();
    const attachment = { object_key: `${tenant}/a.pdf`, name: 'a.pdf', content_type: 'x/y' };
    expect(await sendBot(deps(), request({ attachment }))).toBe('unsupported');
    expect(await sendBot(deps(), request({ target: 'channel' }))).toBe('manual_handoff');
    await expect(sendBot(deps(), request({ chat_id: '09121234567' }))).rejects.toThrow();
    expect(sendCalls()).toBe(before);
  });

  it('a provider refusal is a failed receipt naming its code, never the key', async () => {
    kavenegar.failNext.set('sms/send.json', 418);
    const send = request();
    await expect(sendBot(deps(), send)).rejects.toThrow('Kavenegar sms/send.json failed: 418');
    const { rows } = await pool.query<{ error: string | null }>(
      `SELECT r.error FROM chnl.delivery_receipt r JOIN chnl.message m ON m.id = r.message_id
        WHERE m.client_msg_id = $1 AND r.status = 'failed'`,
      [send.client_msg_id],
    );
    expect(rows[0]?.error).toBe('Kavenegar sms/send.json failed: 418');
  });
});

describe('Kavenegar inbound polling', () => {
  it('stores each SMS of the line once, from the sender number, with one event', async () => {
    inbound(91, '09121234567');
    inbound(92, '+98 935 111 2233');
    inbound(93, '09120000000', false, off.line);
    expect(await pollKavenegar(deps())).toBe(2);
    const { rows } = await pool.query<{ chat: string; body: string; author: string }>(
      `SELECT c.external_chat_id AS chat, m.body, m.author_id AS author FROM chnl.message m
         JOIN chnl.conversation c ON c.id = m.conversation_id
        WHERE m.account_id = $1 AND m.direction = 'in' ORDER BY m.external_message_id`,
      [sms.id],
    );
    expect(rows).toEqual([
      { chat: '+989121234567', body: 'کی می‌رسد؟', author: '+989121234567' },
      { chat: '+989351112233', body: 'کی می‌رسد؟', author: '+989351112233' },
    ]);
    expect([await received('91'), await received('92')]).toEqual([1, 1]);
    expect(await marker()).toBeNull();
    expect(await pollKavenegar(deps())).toBe(0);
    // the disabled account's line is never read: its SMS stays unread
    expect(kavenegar.calls.some((call) => call.params['linenumber'] === off.line)).toBe(false);
    expect(kavenegar.inbox.find((item) => item.messageid === 93)?.read).toBe(false);
  });

  it('after a pass that died with a fetched batch, two racing passes recover it once', async () => {
    // Kavenegar already marked 94 read, but the pass that fetched it never stored it.
    inbound(94, '09121234567', true);
    await pool.query("UPDATE chnl.account SET poll_offset = 'fetching' WHERE id = $1", [sms.id]);
    const passes = await Promise.all([pollKavenegar(deps()), pollKavenegar(deps())]);
    expect(passes[0] + passes[1]).toBe(1);
    expect(await count("chnl.message WHERE external_message_id = '94'")).toBe(1);
    expect(await received('94')).toBe(1);
    expect(await marker()).toBeNull();
  });
});

describe('Kavenegar health and connection test', () => {
  it('health is up with the key; a refused key is down with its code, never the key', async () => {
    await checkChannelHealth(deps());
    const { rows } = await pool.query('SELECT health FROM chnl.account WHERE id = $1', [sms.id]);
    expect(rows[0]?.health).toBe('up');
    const credentials = { api_key: 'not-the-key-0123456789', line_number: sms.line };
    const health = await kavenegarConnector({ credentials, baseUrl: kavenegar.url }).health();
    expect(health).toEqual({ up: false, detail: 'Kavenegar account/info.json failed: 403' });
  });

  it('verifies polling by reading the inbox and text by one test SMS', async () => {
    const credential = JSON.stringify({ api_key: apiKey, line_number: sms.line });
    const test = { provider: 'kavenegar' as const, credential, baseUrl: kavenegar.url };
    const result = await testConnection({ ...test, recipient: '09121234567' });
    expect(result.checks.map((check) => [check.name, check.ok])).toEqual([
      ['connect', true],
      ['inbox', true],
      ['text', true],
    ]);
    expect(result.capabilities['text']?.verified_at).toBeTruthy();
    expect(result.capabilities['polling']?.verified_at).toBeTruthy();
    expect(kavenegar.sent.at(-1)?.params['receptor']).toBe('+989121234567');
    const invalid = await testConnection({ ...test, credential: '{"api_key":"../x"}' });
    expect(invalid.checks).toEqual([
      { name: 'settings', ok: false, detail: 'credential format invalid' },
    ]);
  });
});
