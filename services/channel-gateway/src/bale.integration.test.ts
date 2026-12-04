// @integration — AT-03 on a migrated database: identical Bale webhooks processed in parallel store
// one message and one downstream event. Outbound and health go through the ChannelConnector contract
// against a local Bot API stand-in (the real-service check is `pnpm bot:check bale`, with a bot token).
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import {
  checkChannelHealth,
  HEALTH_CHANGED_EVENT,
  SECRET_HEADER,
  sendBot,
  webhookServer,
} from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
const secret = randomBytes(32).toString('base64url');
const botToken = () => `${randomBytes(4).readUInt32BE()}:${randomBytes(20).toString('hex')}`;
const token = botToken();
const deadToken = botToken();
const unverified = randomUUID();
const dead = randomUUID();
const VERIFIED = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };
const kek = kekFromBytes(randomBytes(32));
const sent: string[] = [];
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let bale: Server;
let baleUrl: string;

function update(messageId: number, text = 'سلام، قیمت پکیج طلایی؟') {
  return {
    update_id: messageId + 1000,
    message: {
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 4242, type: 'private' },
      from: { id: 4242, is_bot: false },
      text,
    },
  };
}

const post = (
  body: unknown,
  headers: Record<string, string> = { [SECRET_HEADER]: secret },
  path = alias,
) =>
  app.inject({
    method: 'POST',
    url: `/api/v1/channels/bale/webhook/${path}`,
    headers: { 'content-type': 'application/json', ...headers },
    payload: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function count(sql: string) {
  return (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0]?.n;
}

/** Bot API stand-in: `sendMessage` succeeds, chat `blocked` fails like Bale does; the dead token is
 * refused like a revoked bot. */
async function startBale() {
  const port = await freePort();
  bale = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      sent.push(request.url ?? '');
      const chat = (JSON.parse(body || '{}') as { chat_id?: string }).chat_id;
      const reply = request.url?.includes(deadToken)
        ? { ok: false, error_code: 401, description: 'Unauthorized' }
        : chat === 'blocked'
          ? { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }
          : { ok: true, result: { message_id: 77 } };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => bale.listen(port, '127.0.0.1', resolve));
  baleUrl = `http://127.0.0.1:${port}`;
}

/** Active Bale account: bot token in `credential_ref`, the shared webhook secret. */
async function createAccount(input: {
  id: string;
  alias: string;
  token: string;
  capabilities: object;
}) {
  const name = `chnl.bale_${input.id}`;
  await storeSecret(pool, kek, { tenantId: tenant, name }, input.token);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       webhook_secret_ref, capabilities, status)
     SELECT $1, $2, 'bale', $3, 'Bale test bot', c.id, w.id, $5, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $2 AND c.name = $4 AND w.tenant_id = $2 AND w.name = 'chnl.bale_webhook'`,
    [input.id, tenant, input.alias, name, JSON.stringify(input.capabilities)],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 12 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bale', 'Bale')", [
    tenant,
  ]);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.bale_webhook' }, secret);
  await createAccount({ id: account, alias, token, capabilities: VERIFIED });
  await createAccount({ id: unverified, alias: randomUUID(), token, capabilities: {} });
  await createAccount({ id: dead, alias: randomUUID(), token: deadToken, capabilities: VERIFIED });
  app = webhookServer({ pool, kek });
  await startBale();
});

afterAll(async () => {
  await app?.close();
  bale?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('Bale webhook (AT-03)', () => {
  it('10 identical webhooks in parallel → one message, one conversation, one event', async () => {
    const responses = await Promise.all(Array.from({ length: 10 }, () => post(update(501))));
    expect(responses.map((response) => response.statusCode)).toEqual(Array(10).fill(200));
    expect(responses.filter((response) => response.json().duplicate === false)).toHaveLength(1);
    expect(await count("chnl.message WHERE direction = 'in'")).toBe(1);
    expect(await count('chnl.conversation')).toBe(1);
    expect(await count("evnt.outbox WHERE event_type = 'message.received.v1'")).toBe(1);
  });

  it('refuses unknown alias, wrong or missing secret and bad bodies without storing anything', async () => {
    const before = await count('chnl.message');
    expect((await post(update(601), {}, randomBytes(32).toString('base64url'))).statusCode).toBe(
      404,
    );
    expect((await post(update(602), { [SECRET_HEADER]: 'wrong' })).statusCode).toBe(401);
    expect((await post(update(603), {})).statusCode).toBe(401);
    expect((await post('{not json')).statusCode).toBe(400);
    expect((await post({ update_id: 'x' })).statusCode).toBe(400);
    expect((await post({ update_id: 9 })).json()).toEqual({ ok: true, duplicate: false });
    expect(await count('chnl.message')).toBe(before);
  });

  it('answers fast: p95 of 30 webhooks under 100 ms', async () => {
    const times: number[] = [];
    for (let id = 700; id < 730; id++) {
      const started = performance.now();
      expect((await post(update(id))).statusCode).toBe(200);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)] ?? Infinity;
    console.info(`AT-03 webhook latency p50 ${times[15]?.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`);
    expect(p95).toBeLessThan(100);
  });
});

const send = (accountId: string, chatId: string, clientMsgId: string = randomUUID()) =>
  sendBot(
    { pool, kek, baseUrls: { bale: baleUrl } },
    {
      channel: 'bale',
      account_id: accountId,
      chat_id: chatId,
      text: 'پاسخ ما',
      client_msg_id: clientMsgId,
    },
  );

async function receiptsOf(clientMsgId: string) {
  const { rows } = await pool.query<{
    status: string;
    provider_ref: string | null;
    error: string | null;
  }>(
    `SELECT r.status, r.provider_ref, r.error FROM chnl.delivery_receipt r
       JOIN chnl.message m ON m.id = r.message_id WHERE m.client_msg_id = $1 ORDER BY r.id`,
    [clientMsgId],
  );
  return rows;
}

const sendCalls = () => sent.filter((url) => url.endsWith('/sendMessage')).length;

describe('Bale outbound text through the connector', () => {
  it('one API call per client_msg_id; real receipts; errors never carry the token', async () => {
    const before = sendCalls();
    const key = randomUUID();
    expect(await send(account, '4242', key)).toBe('sent');
    expect(await send(account, '4242', key)).toBe('duplicate');
    expect(sendCalls() - before).toBe(1);
    const sentReceipts = await receiptsOf(key);
    expect(sentReceipts.map((row) => row.status)).toEqual(['queued', 'sent']);
    expect(sentReceipts[1]?.provider_ref).toBe('77');

    const failedKey = randomUUID();
    const error = await sendBlocked(failedKey);
    expect(String(error)).toContain('bot was blocked');
    const failed = await receiptsOf(failedKey);
    expect(failed.map((row) => row.status)).toEqual(['queued', 'failed']);
    expect(failed[1]?.error).toContain('bot was blocked');
    expect(JSON.stringify([sentReceipts, failed, String(error)])).not.toContain(token);
  });

  it('an unverified capability is refused with UNSUPPORTED_CAPABILITY and nothing is sent', async () => {
    const before = sendCalls();
    const key = randomUUID();
    expect(await send(unverified, '4242', key)).toBe('unsupported');
    expect(await send(unverified, '4242', key)).toBe('duplicate');
    expect(sendCalls()).toBe(before);
    const receipts = await receiptsOf(key);
    expect(receipts.map((row) => row.status)).toEqual(['queued', 'unsupported']);
    expect(receipts[1]?.error).toBe('UNSUPPORTED_CAPABILITY: text');
  });
});

function sendBlocked(clientMsgId: string) {
  return send(account, 'blocked', clientMsgId).then(
    () => null,
    (caught: unknown) => caught,
  );
}

describe('channel health (PRD §8.1)', () => {
  const healthOf = async (id: string) =>
    (
      await pool.query<{ health: string; health_detail: string | null; checked: boolean }>(
        `SELECT health, health_detail, health_checked_at IS NOT NULL AS checked
           FROM chnl.account WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const changes = () => count(`evnt.outbox WHERE event_type = '${HEALTH_CHANGED_EVENT}'`);

  it('marks a dead account down and a live one up; only a change writes an event', async () => {
    expect(await checkChannelHealth({ pool, kek, baseUrls: { bale: baleUrl } })).toBe(3);
    expect(await healthOf(account)).toEqual({ health: 'up', health_detail: null, checked: true });
    const down = await healthOf(dead);
    expect(down?.health).toBe('down');
    expect(down?.health_detail).toBe('Bale getMe failed: Unauthorized');
    expect(down?.health_detail).not.toContain(deadToken);
    expect(await changes()).toBe(3);

    await checkChannelHealth({ pool, kek, baseUrls: { bale: baleUrl } });
    expect(await changes()).toBe(3);
    const { rows } = await pool.query<{ payload: { previous: string; health: string } }>(
      `SELECT payload FROM evnt.outbox WHERE event_type = $1 AND aggregate_id = $2`,
      [HEALTH_CHANGED_EVENT, dead],
    );
    expect(rows.map((row) => row.payload)).toMatchObject([{ previous: 'unknown', health: 'down' }]);
  });
});
