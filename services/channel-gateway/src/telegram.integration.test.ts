// @integration — T-203 on a migrated database: the Telegram driver shares the Bot API code path with
// Bale. AT-03 for Telegram (10 identical parallel webhooks → 1 message, 1 event), media updates kept
// as file references, outbound idempotency against a local Bot API stand-in, and the admin proxy
// setting (`channels.proxy`): picked providers go through the proxy with its login, others directly.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import {
  CATALOG,
  CHANNEL_PROXY_KEY,
  kekFromBytes,
  storeSecret,
  syncDefinitions,
} from '@lavin/settings';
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
import {
  botConnector,
  checkChannelHealth,
  SECRET_HEADER,
  sendBot,
  webhookServer,
} from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const account = randomUUID();
const alias = randomBytes(32).toString('base64url');
const secret = randomBytes(32).toString('base64url');
const token = `${randomBytes(4).readUInt32BE()}:${randomBytes(20).toString('hex')}`;
const PROXY_PASSWORD = randomBytes(12).toString('hex');
const VERIFIED = {
  text: { supported: true, verified_at: '2026-12-01T00:00:00Z' },
  media: { supported: true, verified_at: '2026-12-01T00:00:00Z' },
};
const kek = kekFromBytes(randomBytes(32));
const calls: string[] = [];
const tunnels: (string | undefined)[] = [];
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let telegram: Server;
let proxy: Server;
let telegramUrl: string;
let proxyUrl: string;

async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Bot API stand-in answering like Telegram. */
async function startTelegram() {
  telegram = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      calls.push(request.url?.replace(token, '<token>') ?? '');
      const result = request.url?.endsWith('/getMe') ? { id: 7 } : { message_id: 91 };
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ok: true, result }));
    });
  });
  telegramUrl = await listen(telegram);
}

/** HTTP CONNECT proxy that records each tunnel's Proxy-Authorization header. */
async function startProxy() {
  proxy = createServer();
  proxy.on('connect', (request: { url?: string; headers: IncomingHttpHeaders }, socket, head) => {
    tunnels.push(request.headers['proxy-authorization']);
    const [host, port] = (request.url ?? '').split(':');
    const upstream = connect(Number(port), host ?? '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  proxyUrl = await listen(proxy);
}

function update(messageId: number, extra: Record<string, unknown> = { text: 'سلام از تلگرام' }) {
  return {
    update_id: messageId + 5000,
    message: {
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 9191, type: 'private' },
      from: { id: 9191, is_bot: false },
      ...extra,
    },
  };
}

const post = (body: unknown) =>
  app.inject({
    method: 'POST',
    url: `/api/v1/channels/telegram/webhook/${alias}`,
    headers: { 'content-type': 'application/json', [SECRET_HEADER]: secret },
    payload: JSON.stringify(body),
  });

async function count(sql: string) {
  return (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0]?.n;
}

const send = (clientMsgId: string = randomUUID()) =>
  sendBot(
    { pool, kek, baseUrls: { telegram: telegramUrl } },
    {
      channel: 'telegram',
      account_id: account,
      chat_id: '9191',
      text: 'پاسخ',
      client_msg_id: clientMsgId,
    },
  );

async function setProxy(providers: string[]) {
  const value = {
    url: proxyUrl,
    username: 'lavin',
    password_secret: 'channels.proxy_password',
    providers,
  };
  await pool.query(
    `UPDATE conf.value SET status = 'superseded' WHERE key = $1 AND tenant_id = $2 AND status = 'active'`,
    [CHANNEL_PROXY_KEY, tenant],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     SELECT $1, $2, 'prod', $3, coalesce(max(version), 0) + 1, 'active', $4
       FROM conf.value WHERE key = $1 AND tenant_id = $2`,
    [CHANNEL_PROXY_KEY, tenant, JSON.stringify(value), randomUUID()],
  );
}

async function createAccount() {
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.telegram_webhook' }, secret);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.telegram_token' }, token);
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       webhook_secret_ref, capabilities, status)
     SELECT $1, $2, 'telegram', $3, 'Telegram test bot', c.id, w.id, $4, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $2 AND c.name = 'chnl.telegram_token'
        AND w.tenant_id = $2 AND w.name = 'chnl.telegram_webhook'`,
    [account, tenant, alias, JSON.stringify(VERIFIED)],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 12 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'tg', 'Telegram')", [
    tenant,
  ]);
  await pool.query(
    `INSERT INTO auth.permission (key, module, description)
     VALUES ('admin.settings.change', 'admin', 'settings') ON CONFLICT DO NOTHING`,
  );
  await syncDefinitions(
    pool,
    CATALOG.filter((definition) => definition.key === CHANNEL_PROXY_KEY),
  );
  await storeSecret(
    pool,
    kek,
    { tenantId: tenant, name: 'channels.proxy_password' },
    PROXY_PASSWORD,
  );
  await createAccount();
  app = webhookServer({ pool, kek });
  await Promise.all([startTelegram(), startProxy()]);
});

afterAll(async () => {
  await app?.close();
  telegram?.close();
  proxy?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('Telegram webhook (AT-03 equivalent)', () => {
  it('10 identical webhooks in parallel → one message, one conversation, one event', async () => {
    const responses = await Promise.all(Array.from({ length: 10 }, () => post(update(1))));
    expect(responses.map((response) => response.statusCode)).toEqual(Array(10).fill(200));
    expect(responses.filter((response) => response.json().duplicate === false)).toHaveLength(1);
    expect(await count("chnl.message WHERE direction = 'in'")).toBe(1);
    expect(await count('chnl.conversation')).toBe(1);
    const { rows } = await pool.query<{ payload: { provider: string } }>(
      "SELECT payload FROM evnt.outbox WHERE event_type = 'message.received.v1'",
    );
    expect(rows.map((row) => row.payload.provider)).toEqual(['telegram']);
  });

  it('a wrong secret is refused; a photo is stored as a file reference with its caption', async () => {
    const wrong = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/telegram/webhook/${alias}`,
      headers: { 'content-type': 'application/json', [SECRET_HEADER]: 'wrong' },
      payload: JSON.stringify(update(2)),
    });
    expect(wrong.statusCode).toBe(401);
    const photo = [
      { file_id: 'small', file_size: 10 },
      { file_id: 'large', file_size: 900 },
    ];
    expect((await post(update(3, { photo, caption: 'رسید' }))).statusCode).toBe(200);
    const { rows } = await pool.query<{ body: string; attachments: unknown }>(
      `SELECT body, attachments FROM chnl.message WHERE external_message_id = '9191:3'`,
    );
    expect(rows[0]).toEqual({
      body: 'رسید',
      attachments: [{ kind: 'photo', provider_file_id: 'large', size: 900 }],
    });
  });
});

describe('Telegram outbound and proxy', () => {
  it('one Bot API call per client_msg_id, directly while no proxy is set', async () => {
    const key = randomUUID();
    expect(await send(key)).toBe('sent');
    expect(await send(key)).toBe('duplicate');
    expect(calls.filter((call) => call.endsWith('/sendMessage'))).toEqual([
      '/bot<token>/sendMessage',
    ]);
    expect(tunnels).toEqual([]);
  });

  it('with Telegram picked in channels.proxy, sends and health checks go through the proxy', async () => {
    await setProxy(['telegram']);
    expect(await send()).toBe('sent');
    expect(await checkChannelHealth({ pool, kek, baseUrls: { telegram: telegramUrl } })).toBe(1);
    const login = `Basic ${Buffer.from(`lavin:${PROXY_PASSWORD}`).toString('base64')}`;
    expect(tunnels.length).toBeGreaterThanOrEqual(1);
    expect(new Set(tunnels)).toEqual(new Set([login]));
    const { rows } = await pool.query<{ health: string }>(
      'SELECT health FROM chnl.account WHERE id = $1',
      [account],
    );
    expect(rows[0]?.health).toBe('up');
  });

  it('media out: an image goes as sendPhoto, other files as sendDocument (multipart)', async () => {
    const connector = botConnector({ provider: 'telegram', token, baseUrl: telegramUrl });
    const png = { name: 'a.png', contentType: 'image/png', content: Buffer.from('png') };
    const pdf = { name: 'a.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF') };
    expect(await connector.sendMedia({ to: '9191', file: png, caption: 'عکس' })).toEqual({
      providerRef: '91',
    });
    await connector.sendMedia({ to: '9191', file: pdf });
    expect(calls.slice(-2)).toEqual(['/bot<token>/sendPhoto', '/bot<token>/sendDocument']);
  });

  it('a proxy set only for other providers leaves Telegram direct', async () => {
    await setProxy(['bale']);
    const before = tunnels.length;
    expect(await send()).toBe('sent');
    expect(tunnels.length).toBe(before);
  });
});
