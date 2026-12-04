// @integration — T-208 on a migrated database: the public webchat ingress. An allowed origin opens an
// anonymous session (consent first) and sends into the inbound pipeline; any other origin → 403;
// a flood → 429; a reply sent through `message.send.requested.v1` reaches the visitor once.
import { randomBytes, randomUUID } from 'node:crypto';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { sendWebchat, webhookServer } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
const SHOP = 'https://shop.example';
const kek = kekFromBytes(randomBytes(32));
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'wc', 'وب‌چت')", [tenant]);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.webchat' }, randomUUID());
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, webhook_secret_ref,
                               status, settings)
     SELECT $1, $2, 'webchat', $3, 'وب‌چت', id, 'active', $4 FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = 'chnl.webchat'`,
    [account, tenant, alias, JSON.stringify({ allowed_origins: [SHOP] })],
  );
  app = webhookServer({ pool, kek });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

const at = (path: string) => `/public/webchat/${alias}${path}`;
function call(options: InjectOptions & { origin?: string | null; token?: string; ip?: string }) {
  const { origin = SHOP, token, ip = '127.0.0.1', ...rest } = options;
  return app.inject({
    ...rest,
    remoteAddress: ip,
    headers: {
      'content-type': 'application/json',
      ...(origin ? { origin } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
}

async function session(ip = '127.0.0.1') {
  const response = await call({
    method: 'POST',
    url: at('/sessions'),
    payload: { consent: true },
    ip,
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ visitor_id: string; token: string }>();
}

const send = (token: string, text: string, clientMsgId = randomUUID(), ip = '127.0.0.1') =>
  call({
    method: 'POST',
    url: at('/messages'),
    token,
    ip,
    payload: { text, client_msg_id: clientMsgId },
  });

describe('webchat ingress (T-208)', () => {
  it('serves the widget script with a strict CSP', async () => {
    const widget = await app.inject({ method: 'GET', url: '/public/webchat/widget.js' });
    expect(widget.statusCode).toBe(200);
    expect(widget.headers['content-type']).toContain('text/javascript');
    expect(widget.headers['content-security-policy']).toContain("default-src 'none'");
    expect(widget.body).not.toMatch(/\.innerHTML\s*=|\beval\(|new Function/);
  });

  it('an allowed origin opens a session after consent and sends into the inbound pipeline', async () => {
    const config = await call({ method: 'GET', url: at('/config') });
    expect(config.statusCode).toBe(200);
    expect(config.headers['access-control-allow-origin']).toBe(SHOP);
    expect(config.json()).toMatchObject({ labels: { send: 'ارسال' } });
    const preflight = await call({ method: 'OPTIONS', url: at('/messages') });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-headers']).toContain('authorization');
    expect((await call({ method: 'POST', url: at('/sessions'), payload: {} })).statusCode).toBe(
      400,
    );

    const visitor = await session();
    const clientMsgId = randomUUID();
    expect((await send(visitor.token, 'سلام، قیمت ارسال؟', clientMsgId)).json()).toEqual({
      duplicate: false,
    });
    expect((await send(visitor.token, 'سلام، قیمت ارسال؟', clientMsgId)).json()).toEqual({
      duplicate: true,
    });
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM evnt.outbox o JOIN chnl.message m ON m.id = o.aggregate_id
         JOIN chnl.conversation c ON c.id = m.conversation_id
        WHERE o.event_type = 'message.received.v1' AND c.external_chat_id = $1`,
      [visitor.visitor_id],
    );
    expect(rows[0]).toEqual({ n: 1 });
    expect((await call({ method: 'POST', url: at('/messages'), payload: {} })).statusCode).toBe(
      401,
    );
    const forged = `${visitor.token.split('.')[0]}.${randomBytes(32).toString('base64url')}`;
    expect((await send(forged, 'x')).statusCode).toBe(401);
  });

  it('any other origin, or none, is refused with 403', async () => {
    for (const origin of ['https://evil.example', 'http://shop.example', null]) {
      expect((await call({ method: 'GET', url: at('/config'), origin })).statusCode).toBe(403);
      const opened = await call({
        method: 'POST',
        url: at('/sessions'),
        origin,
        payload: { consent: true },
      });
      expect(opened.statusCode).toBe(403);
      expect(opened.headers['access-control-allow-origin']).toBeUndefined();
    }
    expect(
      (await call({ method: 'OPTIONS', url: at('/messages'), origin: 'https://evil.example' }))
        .statusCode,
    ).toBe(403);
    const unknown = `/public/webchat/${randomBytes(32).toString('base64url')}/config`;
    expect((await call({ method: 'GET', url: unknown })).statusCode).toBe(404);
  });

  it('a flood from one address → 429, others unaffected', async () => {
    const visitor = await session('10.1.1.1');
    const codes: number[] = [];
    for (let index = 0; index < 25; index++)
      codes.push((await send(visitor.token, `پیام ${index}`, randomUUID(), '10.1.1.1')).statusCode);
    expect(codes.slice(0, 20).every((code) => code === 202)).toBe(true);
    expect(codes.slice(20)).toEqual([429, 429, 429, 429, 429]);
    expect((await send(visitor.token, 'از جای دیگر', randomUUID(), '10.1.1.2')).statusCode).toBe(
      202,
    );
  });

  it('a reply from the inbox reaches the visitor exactly once', async () => {
    const visitor = await session('10.2.2.2');
    await send(visitor.token, 'سفارش من کجاست؟', randomUUID(), '10.2.2.2');
    const reply = {
      channel: 'webchat' as const,
      account_id: account,
      chat_id: visitor.visitor_id,
      text: 'امروز ارسال می‌شود.',
      client_msg_id: randomUUID(),
    };
    expect(await sendWebchat(pool, reply)).toBe('sent');
    expect(await sendWebchat(pool, reply)).toBe('duplicate');
    const read = await call({
      method: 'GET',
      url: at('/messages'),
      token: visitor.token,
      ip: '10.2.2.2',
    });
    const { messages } = read.json<{ messages: { direction: string; text: string }[] }>();
    expect(messages.map((message) => `${message.direction}:${message.text}`)).toEqual([
      'in:سفارش من کجاست؟',
      'out:امروز ارسال می‌شود.',
    ]);
    const other = await session('10.2.2.3');
    const foreign = await call({
      method: 'GET',
      url: at('/messages'),
      token: other.token,
      ip: '10.2.2.3',
    });
    expect(foreign.json()).toEqual({ messages: [] });
  });
});
