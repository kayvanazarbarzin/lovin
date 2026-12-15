// @integration — T-531 admin-defined SMS panels, outbound, on a migrated database with a local panel
// stand-in: an SMS.ir-shaped account sends one SMS per client_msg_id with the documented request; a
// payamak-panel refusal (HTTP 200, RetStatus 2) is a failed receipt naming only the code; media,
// channel posts and non-E.164 chat ids are refused without a panel call; a panel URL on a private
// address is never called unless the operator allows the host, redirects are not followed; health
// and the connection test (connect, inbox, text); no secret in any error, receipt or detail.
import { randomBytes, randomUUID } from 'node:crypto';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startSmsPanel,
  withClient,
  type LavinDatabase,
  type SmsPanelStandIn,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { checkChannelHealth, sendBot, testConnection, type BotSend } from './index.ts';
import { addSmsAccount, PANEL_SECRETS, presetAt } from './test-support/sms-http.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
const smsir = randomUUID();
const payamak = randomUUID();
let database: LavinDatabase;
let pool: pg.Pool;
let panel: SmsPanelStandIn;

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'sms', 'SMS')", [tenant]);
  panel = await startSmsPanel();
  panel.on('POST /v1/send/bulk', {
    json: { status: 1, message: 'موفق', data: { packId: 'p-1', messageIds: [86522023], cost: 1 } },
  });
  panel.on('GET /v1/credit', { json: { status: 1, message: 'موفق', data: 165.3 } });
  panel.on('GET /v1/receive/live', { json: { status: 1, message: 'موفق', data: [] } });
  panel.on('POST /api/SendSMS/SendSMS', {
    json: { Value: '2', RetStatus: 2, StrRetStatus: 'NotEnoughCredit' },
  });
  const definition = presetAt('smsir', panel.url);
  await addSmsAccount(pool, kek, { tenant, id: smsir, definition });
  const login = presetAt('payamak_panel', panel.url);
  await addSmsAccount(pool, kek, { tenant, id: payamak, definition: login });
});

afterAll(async () => {
  await panel?.close();
  await pool?.end();
  await database?.container.stop();
});

const deps = () => ({ pool, kek, internalHosts: [panel.host] });
const request = (extra: Partial<BotSend> = {}): BotSend => ({
  channel: 'sms_http',
  account_id: smsir,
  chat_id: '+989121234567',
  text: 'سفارش شما ارسال شد.',
  client_msg_id: randomUUID(),
  ...extra,
});
const sends = () => panel.requests.filter((seen) => seen.path.endsWith('/send/bulk')).length;
const receipts = async (clientMsgId: string) =>
  (
    await pool.query<{ status: string; provider_ref: string | null; error: string | null }>(
      `SELECT r.status, r.provider_ref, r.error FROM chnl.delivery_receipt r
         JOIN chnl.message m ON m.id = r.message_id WHERE m.client_msg_id = $1 ORDER BY r.id`,
      [clientMsgId],
    )
  ).rows;

describe('admin-defined SMS panel outbound', () => {
  it('sends one SMS per client_msg_id with the documented SMS.ir request', async () => {
    const send = request();
    expect(await sendBot(deps(), send)).toBe('sent');
    expect(await sendBot(deps(), send)).toBe('duplicate');
    const sent = panel.requests.filter((seen) => seen.path === '/v1/send/bulk');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers['x-api-key']).toBe(PANEL_SECRETS.api_key);
    expect(JSON.parse(sent[0]?.body ?? '')).toEqual({
      lineNumber: 30001234,
      messageText: 'سفارش شما ارسال شد.',
      mobiles: ['09121234567'],
    });
    expect((await receipts(send.client_msg_id)).map((row) => row.status)).toEqual([
      'queued',
      'sent',
    ]);
    expect((await receipts(send.client_msg_id))[1]?.provider_ref).toBe('86522023');
  });

  it('a panel refusal with HTTP 200 is a failed receipt with the code only', async () => {
    const send = request({ account_id: payamak });
    await expect(sendBot(deps(), send)).rejects.toThrow('send failed: 200 2');
    const form = new URLSearchParams(panel.requests.at(-1)?.body);
    expect(form.get('to')).toBe('09121234567');
    expect(form.get('password')).toBe(PANEL_SECRETS.password);
    const failed = (await receipts(send.client_msg_id)).find((row) => row.status === 'failed');
    expect(failed?.error).toBe('send failed: 200 2');
  });

  it('refuses media, channel posts and non-E.164 chat ids without calling the panel', async () => {
    const before = sends();
    const attachment = { object_key: `${tenant}/a.pdf`, name: 'a.pdf', content_type: 'x/y' };
    expect(await sendBot(deps(), request({ attachment }))).toBe('unsupported');
    expect(await sendBot(deps(), request({ target: 'channel' }))).toBe('manual_handoff');
    await expect(sendBot(deps(), request({ chat_id: '09121234567' }))).rejects.toThrow();
    expect(sends()).toBe(before);
  });

  it('never calls a private address the operator did not allow, nor follows a redirect', async () => {
    const before = panel.requests.length;
    await expect(sendBot({ pool, kek }, request())).rejects.toThrow(
      'send failed: address not allowed',
    );
    expect(panel.requests.length).toBe(before);
    panel.on('GET /v1/credit', { status: 302, headers: { location: 'http://10.0.0.1/' } });
    const credential = JSON.stringify(presetAt('smsir', panel.url));
    const result = await testConnection({
      provider: 'sms_http',
      credential,
      internalHosts: [panel.host],
    });
    expect(result.checks).toEqual([{ name: 'connect', ok: false, detail: 'health failed: 302' }]);
    panel.on('GET /v1/credit', { json: { status: 1, data: 165.3 } });
  });
});

describe('admin-defined SMS panel health and connection test', () => {
  it('tests connect, inbox and a text; health reports a refusal without the key', async () => {
    const credential = JSON.stringify(presetAt('smsir', panel.url));
    const test = { provider: 'sms_http' as const, credential, internalHosts: [panel.host] };
    const result = await testConnection({ ...test, recipient: '09121234567' });
    expect(result.checks.map((check) => `${check.name}:${check.ok}`)).toEqual([
      'connect:true',
      'inbox:true',
      'text:true',
    ]);
    expect(result.capabilities).toMatchObject({
      text: { supported: true, verified_at: expect.any(String) },
      polling: { supported: true, verified_at: expect.any(String) },
    });
    const invalid = await testConnection({ ...test, credential: '{"line":"1"}' });
    expect(invalid.ok).toBe(false);

    panel.on('GET /v1/credit', { status: 401, json: { status: 10, message: 'کلید نامعتبر' } });
    await checkChannelHealth(deps());
    const { rows } = await pool.query(
      'SELECT health, health_detail FROM chnl.account WHERE id = $1',
      [smsir],
    );
    expect(rows[0]).toEqual({ health: 'down', health_detail: 'health failed: 401 10' });
    expect(JSON.stringify(rows)).not.toContain(PANEL_SECRETS.api_key);
  });
});
