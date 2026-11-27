// @integration — AT-03 on a migrated database: identical Bale webhooks processed in parallel store
// one message and one downstream event. Outbound uses a local Bot API stand-in (the real-service
// capability check is `pnpm bale:check`, which needs a bot token).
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
import { baleApi, SECRET_HEADER, sendText, webhookServer } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
const secret = randomBytes(32).toString('base64url');
const token = `${randomBytes(4).readUInt32BE()}:${randomBytes(20).toString('hex')}`;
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

/** Bot API stand-in: `sendMessage` succeeds, chat `blocked` fails like Bale does. */
async function startBale() {
  const port = await freePort();
  bale = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      sent.push(request.url ?? '');
      const chat = (JSON.parse(body || '{}') as { chat_id?: string }).chat_id;
      const reply =
        chat === 'blocked'
          ? { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }
          : { ok: true, result: { message_id: 77 } };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => bale.listen(port, '127.0.0.1', resolve));
  baleUrl = `http://127.0.0.1:${port}`;
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 12 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bale', 'Bale')", [
    tenant,
  ]);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.bale_webhook' }, secret);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, webhook_secret_ref, status)
     SELECT $1, $2, 'bale', $3, 'Bale test bot', id, 'active' FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = 'chnl.bale_webhook'`,
    [account, tenant, alias],
  );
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

describe('Bale outbound text', () => {
  it('one API call per client_msg_id; real receipts; errors never carry the token', async () => {
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM chnl.conversation LIMIT 1');
    const api = baleApi({ token, baseUrl: baleUrl });
    const base = {
      account: { id: account, tenantId: tenant },
      conversationId: rows[0]?.id ?? '',
      text: 'پاسخ ما',
    };
    const key = randomUUID();
    expect((await sendText(pool, api, { ...base, chatId: '4242', clientMsgId: key })).status).toBe(
      'sent',
    );
    expect((await sendText(pool, api, { ...base, chatId: '4242', clientMsgId: key })).status).toBe(
      'duplicate',
    );
    expect(sent.filter((url) => url.endsWith('/sendMessage'))).toHaveLength(1);
    const failed = await sendText(pool, api, {
      ...base,
      chatId: 'blocked',
      clientMsgId: randomUUID(),
    });
    expect(failed.status).toBe('failed');
    const receipts = await pool.query<{
      status: string;
      provider_ref: string | null;
      error: string | null;
    }>('SELECT status, provider_ref, error FROM chnl.delivery_receipt ORDER BY id');
    expect(receipts.rows.map((row) => row.status)).toEqual(['queued', 'sent', 'queued', 'failed']);
    expect(receipts.rows[1]?.provider_ref).toBe('77');
    expect(receipts.rows[3]?.error).toContain('bot was blocked');
    expect(JSON.stringify(receipts.rows)).not.toContain(token);
  });
});
