// @integration — T-531 admin-defined SMS panels, inbound, on a migrated database with a local panel
// stand-in. Webhook (payamak-panel «انتقال ترافیک», AT-03 style): two identical calls in parallel →
// one message and one event; GET and form POST; an unknown, disabled or polling account's alias →
// 404 before the body is read; an ignored sender still gets OK; a too-large body 413. Polling: two
// passes in parallel store each SMS once with one event; another line's SMS is skipped; the IPPanel
// cursor moves to the largest id and the next read starts after it; a panel without message ids
// (Iran Payamak) stores a repeated item once.
import { randomBytes, randomUUID } from 'node:crypto';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startSmsPanel,
  withClient,
  type LavinDatabase,
  type PanelRequest,
  type SmsPanelStandIn,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { pollSmsHttp, webhookServer } from './index.ts';
import { addSmsAccount, presetAt } from './test-support/sms-http.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
const ids = { hook: randomUUID(), off: randomUUID(), ippanel: randomUUID(), iran: randomUUID() };
const alias: Record<string, string> = {};
let database: LavinDatabase;
let pool: pg.Pool;
let panel: SmsPanelStandIn;
let app: FastifyInstance;

const now = () => Math.floor(Date.now() / 1000);
const ippanelItems = [
  {
    messages_inbox_id: 501,
    from: '+989121234567',
    number: '+9830001234',
    message: 'سلام',
    time: now(),
  },
  {
    messages_inbox_id: 502,
    from: '09351112233',
    number: '+9830001234',
    message: 'قیمت؟',
    time: now(),
  },
  {
    messages_inbox_id: 503,
    from: '09120000000',
    number: '+9850009999',
    message: 'خط دیگر',
    time: now(),
  },
];
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const iranItems = [
  { from: '09129998877', to: '30001234', text: 'پیگیری', recievedAt: daysAgo(0) },
  { from: '09127776655', to: '30001234', text: 'تاریخچه', recievedAt: daysAgo(3) },
];

function afterCursor(request: PanelRequest) {
  const from = Number(JSON.parse(request.body).filters.from_id);
  const data = ippanelItems.filter((item) => item.messages_inbox_id > from);
  return { json: { data, meta: { status: true, message_code: '200-1' } } };
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'in', 'SMS')", [tenant]);
  panel = await startSmsPanel();
  panel.on('POST /v1/api/report/messages-inbox', afterCursor);
  panel.on('GET /ws/v1/inbox', { json: { status: 'success', data: { data: iranItems } } });
  const add = (id: string, definition: ReturnType<typeof presetAt>, status?: string) =>
    addSmsAccount(pool, kek, { tenant, id, definition, ...(status ? { status } : {}) });
  alias['hook'] = await add(ids.hook, presetAt('payamak_panel', panel.url));
  alias['off'] = await add(ids.off, presetAt('payamak_panel', panel.url), 'disabled');
  alias['ippanel'] = await add(ids.ippanel, presetAt('ippanel', panel.url));
  await add(ids.iran, presetAt('iranpayamak', panel.url));
  await pool.query(
    `INSERT INTO chnl.account_version (tenant_id, account_id, version, state, display_name, mode,
                                       credential_ref, tested_at)
     SELECT tenant_id, id, 1, 'active', display_name, mode, credential_ref, now()
       FROM chnl.account WHERE id = $1`,
    [ids.iran],
  );
  app = webhookServer({ pool, kek });
});

afterAll(async () => {
  await app?.close();
  await panel?.close();
  await pool?.end();
  await database?.container.stop();
});

const hook = (key: string, query: string) =>
  app.inject({ method: 'GET', url: `/api/v1/channels/sms_http/webhook/${key}?${query}` });
const messagesOf = async (accountId: string) =>
  (
    await pool.query<{ chat: string; body: string; events: number }>(
      `SELECT c.external_chat_id AS chat, m.body,
              (SELECT count(*)::int FROM evnt.outbox o WHERE o.aggregate_id = m.id
                  AND o.event_type = 'message.received.v1') AS events
         FROM chnl.message m JOIN chnl.conversation c ON c.id = m.conversation_id
        WHERE m.account_id = $1 AND m.direction = 'in' ORDER BY c.external_chat_id, m.body`,
      [accountId],
    )
  ).rows;

describe('SMS panel webhook', () => {
  it('two identical forwards in parallel give one message and one event', async () => {
    const query = `from=09121234567&to=30001234&body=${encodeURIComponent('سلام، سفارشم؟')}`;
    const replies = await Promise.all([
      hook(alias['hook'] ?? '', query),
      hook(alias['hook'] ?? '', query),
    ]);
    expect(replies.map((reply) => [reply.statusCode, reply.body])).toEqual([
      [200, 'OK'],
      [200, 'OK'],
    ]);
    const form = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/sms_http/webhook/${alias['hook']}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'from=%2B989351112233&to=30001234&body=salam',
    });
    expect(form.statusCode).toBe(200);
    expect(await messagesOf(ids.hook)).toEqual([
      { chat: '+989121234567', body: 'سلام، سفارشم؟', events: 1 },
      { chat: '+989351112233', body: 'salam', events: 1 },
    ]);
  });

  it('unknown, disabled or polling aliases are 404; ignored senders OK; large bodies 413', async () => {
    const query = 'from=09121234567&body=x';
    expect((await hook(randomBytes(32).toString('base64url'), query)).statusCode).toBe(404);
    expect((await hook(alias['off'] ?? '', query)).statusCode).toBe(404);
    expect((await hook(alias['ippanel'] ?? '', query)).statusCode).toBe(404);
    const named = await hook(alias['hook'] ?? '', 'from=Bank&body=x');
    expect([named.statusCode, named.body]).toEqual([200, 'OK']);
    const big = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/sms_http/webhook/${alias['hook']}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `from=09121234567&body=${'x'.repeat(17_000)}`,
    });
    expect(big.statusCode).toBe(413);
    expect(await messagesOf(ids.hook)).toHaveLength(2);
  });
});

describe('SMS panel polling', () => {
  it('parallel passes store each SMS once, skip history before activation; the cursor moves on', async () => {
    const deps = { pool, kek, internalHosts: [panel.host] };
    const stored = await Promise.all([pollSmsHttp(deps), pollSmsHttp(deps)]);
    expect(stored[0] + stored[1]).toBe(3); // 2 of IPPanel's line + 1 of Iran Payamak (1 too old)
    expect(await messagesOf(ids.ippanel)).toEqual([
      { chat: '+989121234567', body: 'سلام', events: 1 },
      { chat: '+989351112233', body: 'قیمت؟', events: 1 },
    ]);
    expect(await messagesOf(ids.iran)).toEqual([
      { chat: '+989129998877', body: 'پیگیری', events: 1 },
    ]);
    const { rows } = await pool.query('SELECT poll_offset FROM chnl.account WHERE id = $1', [
      ids.ippanel,
    ]);
    expect(rows[0]?.poll_offset).toBe('503');
    expect(await pollSmsHttp(deps)).toBe(0);
    const last = panel.requests.filter((seen) => seen.path.endsWith('/messages-inbox')).at(-1);
    expect(JSON.parse(last?.body ?? '{}').filters.from_id).toBe(503);
  });
});
