// @integration — T-350 channel, AI and meeting endpoints as admin settings, per group: an address
// the SSRF guard refuses (or that does not answer) fails its test and nothing changes; a good one,
// once a second admin approves, is used by the next send / AI call / meeting link without restart.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadAccess } from '@lavin/authz';
import { ollamaDriver, resolveModel } from '@lavin/ai-gateway';
import { sendBot } from '@lavin/channel-gateway';
import { CATALOG, kekFromBytes, storeSecret } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { decodeJwt } from 'jose';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { gatewayEmbedder } from './modules/knowledge/index.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { liveGateway } from './modules/ai/index.ts';
import { channelRoutes } from './modules/channels/index.ts';
import { jitsiMinter } from './modules/meetings/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const kek = kekFromBytes(Buffer.alloc(32, 5));
const DEAD = 'http://127.0.0.1:1';
const PRIVATE = 'http://10.255.255.1:8080';
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let admin: TestPerson;
let approver: TestPerson;
let outsider: TestPerson;
type Stub = Awaited<ReturnType<typeof stub>>;
let bot: Stub;
let gateway: Stub;
let ollama: Stub;
let jitsi: Stub;

/** HTTP stand-in: answers a path ending in a `routes` key with its JSON (200), else 404. */
async function stub(routes: Record<string, unknown>) {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0] ?? '';
    seen.push(`${request.method} ${path}`);
    request.resume();
    request.on('end', () => {
      const body = Object.entries(routes).find(([suffix]) => path.endsWith(suffix))?.[1];
      response
        .writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' })
        .end(JSON.stringify(body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, host: new URL(url).host, seen, close: () => server.close() };
}

async function startApp() {
  const issuer = await createTestIssuer();
  const person = (role: string) => createPerson(pool, issuer, { tenantId: tenant, role });
  [admin, approver, outsider] = [
    await person('system_admin'),
    await person('security_admin'),
    await person('support_supervisor'),
  ];
  const audit = createAuditStore(pool);
  const internalHosts = [bot.host, gateway.host, ollama.host, jitsi.host, '127.0.0.1:1'];
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      settingsRoutes({ pool, audit, kek, definitions: CATALOG, internalHosts }),
      channelRoutes({ pool, audit, kek, publicUrl: 'https://env.example' }),
    ],
  });
}

beforeAll(async () => {
  ({ database, pool } = await startMigratedDatabase(8));
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'ep', 'نشانی‌ها')", [
    tenant,
  ]);
  bot = await stub({ '/sendMessage': { ok: true, result: { message_id: 77 } } });
  gateway = await stub({ '/health/live': { status: 'ok' }, '/v1/embed': { vectors: [[0.5]] } });
  ollama = await stub({
    '/api/tags': { models: [] },
    '/api/embed': { embeddings: [[0.25]], prompt_eval_count: 1 },
  });
  jitsi = await stub({ '/': {} });
  await startApp();
}, 300_000);

afterAll(async () => {
  for (const server of [bot, gateway, ollama, jitsi]) server?.close();
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

function call(who: TestPerson, options: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = options;
  const headers = { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) };
  return app.inject({ ...rest, url: `/api/v1${String(options.url)}`, headers });
}
const change = (key: string, value: unknown, who = admin) =>
  call(who, { method: 'PUT', url: `/admin/settings/${key}`, payload: { value }, ifMatch: '"0"' });
const test = (key: string, value: unknown) =>
  call(admin, { method: 'POST', url: `/admin/settings/${key}/test`, payload: { value } });

/** Change → test passes → pending → a second admin approves → active. */
async function activate(key: string, value: unknown) {
  const pending = await change(key, value);
  expect(pending.statusCode, pending.body).toBe(202);
  const { version } = pending.json() as { version: number };
  const approved = await call(approver, {
    method: 'POST',
    url: `/admin/settings/${key}/approve`,
    payload: { version },
  });
  expect(approved.json()).toMatchObject({ status: 'active' });
}

async function expectRefused(key: string, value: unknown, reason: string) {
  const refused = await change(key, value);
  expect(refused.statusCode).toBe(422);
  expect(refused.json()).toMatchObject({ code: 'SETTING_TEST_FAILED', detail: reason });
}

describe('T-350 channels', () => {
  it('a private or silent Bot API address fails; the approved one is used by the next send', async () => {
    await expectRefused('channels.bot_api_urls', { bale: PRIVATE }, 'bale_private_address');
    expect((await test('channels.bot_api_urls', { telegram: DEAD })).json()).toEqual({
      ok: false,
      reason: 'telegram_unreachable',
    });
    const account = await baleAccount();
    await activate('channels.bot_api_urls', { bale: bot.url });
    const sent = await sendBot(
      { pool, kek, baseUrls: { bale: DEAD } },
      {
        channel: 'bale',
        account_id: account.id,
        chat_id: '4242',
        text: 'سلام',
        client_msg_id: randomUUID(),
      },
    );
    expect(sent).toBe('sent');
    expect(bot.seen).toContain(`POST /bot${account.token}/sendMessage`);
  });

  it('webhook URLs follow the approved ops.public_base_url', async () => {
    const before = await call(admin, { url: '/channels/accounts' });
    expect(before.json()[0].webhook_url).toMatch(/^https:\/\/env\.example\/api\/v1\/channels\//);
    await activate('ops.public_base_url', 'https://lavin.example.ir');
    const after = await call(admin, { url: '/channels/accounts' });
    expect(after.json()[0].webhook_url).toMatch(/^https:\/\/lavin\.example\.ir\/api\/v1\//);
  });

  it('a manager without admin.integrations.manage is refused', async () => {
    expect((await change('channels.bot_api_urls', { bale: bot.url }, outsider)).statusCode).toBe(
      403,
    );
  });
});

describe('T-350 AI', () => {
  it('AI gateway: refused address fails; the approved one serves the next embed call', async () => {
    await expectRefused('ai.gateway_url', PRIVATE, 'private_address');
    await expectRefused('ai.gateway_url', DEAD, 'unreachable');
    await activate('ai.gateway_url', gateway.url);
    const embed = gatewayEmbedder(liveGateway(pool, { url: DEAD, token: async () => 't' }));
    expect(await embed(['سلام'])).toEqual([[0.5]]);
    expect(gateway.seen).toContain('POST /v1/embed');
  });

  it('Ollama: a non-Ollama answer fails; the approved address serves the gateway', async () => {
    await expectRefused('ai.ollama_url', bot.url, 'unexpected_answer');
    expect((await test('ai.vllm_url', `${ollama.url}/v1`)).json()).toEqual({
      ok: false,
      reason: 'unexpected_answer',
    });
    await activate('ai.ollama_url', ollama.url);
    const resolved = await resolveModel(
      { pool, ollama: ollamaDriver({ baseUrl: DEAD }) },
      tenant,
      'embed',
    );
    if (!resolved.ok) throw new Error(resolved.code);
    const signal = AbortSignal.timeout(10_000);
    const result = await resolved.provider.embed({ model: 'bge-m3', texts: ['متن'], signal });
    expect(result.vectors).toEqual([[0.25]]);
    expect(ollama.seen).toContain('POST /api/embed');
  });
});

describe('T-350 meetings', () => {
  it('Jitsi: a private address fails; the approved one is in the next meeting link', async () => {
    const value = { public_url: PRIVATE, app_id: 'lavin2', domain: 'meet.lavin' };
    await expectRefused('meet.jitsi', value, 'private_address');
    await storeSecret(
      pool,
      kek,
      { tenantId: tenant, name: 'meet.jitsi_app_secret' },
      's'.repeat(32),
    );
    const minter = jitsiMinter({
      pool,
      kek,
      config: { publicUrl: 'https://env-jitsi.example', appId: 'lavin', domain: 'meet.jitsi' },
    });
    const meeting = { room_name: 'room-1', starts_at: new Date(), ends_at: new Date() };
    const participant = { id: randomUUID(), name: 'کاربر', moderator: true };
    expect((await minter.mint(tenant, meeting, participant))?.url).toMatch(/^https:\/\/env-jitsi/);
    await activate('meet.jitsi', { ...value, public_url: jitsi.url });
    const link = await minter.mint(tenant, meeting, participant);
    expect(link?.url.startsWith(`${jitsi.url}/room-1?jwt=`)).toBe(true);
    expect(decodeJwt(link?.token ?? '')).toMatchObject({ iss: 'lavin2', sub: 'meet.lavin' });
  });
});

/** Active Bale account with a bot token and the shared webhook secret (as bale.integration does). */
async function baleAccount() {
  const id = randomUUID();
  const token = `${randomBytes(4).readUInt32BE()}:${randomBytes(20).toString('hex')}`;
  const name = `chnl.bale_${id}`;
  await storeSecret(pool, kek, { tenantId: tenant, name }, token);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'chnl.bale_webhook' }, 'w'.repeat(43));
  const capabilities = { text: { supported: true, verified_at: '2026-12-01T00:00:00Z' } };
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref,
       webhook_secret_ref, capabilities, status)
     SELECT $1, $2, 'bale', $3, 'Bale', c.id, w.id, $5, 'active'
       FROM conf.secret_ref c, conf.secret_ref w
      WHERE c.tenant_id = $2 AND c.name = $4 AND w.tenant_id = $2 AND w.name = 'chnl.bale_webhook'`,
    [id, tenant, randomBytes(32).toString('base64url'), name, JSON.stringify(capabilities)],
  );
  return { id, token };
}
