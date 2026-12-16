// @integration — T-508 ad platform connectors on a migrated DB with the real matrix and a local
// stand-in platform (`startSmsPanel`, a programmable HTTP server): the system admin defines the
// connector (secrets write-only), a connector that is off makes no outbound call, an enabled one
// pulls the account's recent days with label `api` and a repeated pull changes nothing, a failure
// keeps the figures, shows on the health card and backs off, the test pull saves nothing, other
// roles and tenants are refused, and the secret appears in no response, log line or audit row.
import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled, kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSmsPanel,
  type SmsPanelStandIn,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes, pullAdConnectors } from './modules/marketing/index.ts';
import { createTokenVerifier } from './auth.ts';
import { ids, people, seedAds, tenant } from './test-support/ads.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const SECRET = randomBytes(20).toString('hex');
const START = Date.parse('2026-12-16T06:00:00Z'); // Tehran: 2026-12-16, so yesterday = 12-15
const HOUR = 3_600_000;
const logs: string[] = [];
const bodies: string[] = [];
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let platform: SmsPanelStandIn;
let database: Awaited<ReturnType<typeof startMigratedDatabase>>['database'];
let admin: TestPerson;
let stranger: TestPerson;
let accountId = '';
type Json = Record<string, unknown>;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  ({ pool, database } = started);
  const issuer = await createTestIssuer();
  await seedAds(pool, issuer);
  const other = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'other', 'دیگر')", [
    other,
  ]);
  admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'system_admin' });
  stranger = await createPerson(pool, issuer, { tenantId: other, role: 'system_admin' });
  platform = await startSmsPanel();
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    logger: { level: 'debug', stream },
    modules: [
      marketingRoutes({
        pool,
        audit,
        webUrl: 'https://crm.example.ir',
        connectors: { kek, internalHosts: [platform.host] },
      }),
    ],
  });
  for (const [tenantId, actor] of [
    [tenant, people.managerA.id],
    [other, stranger.id],
  ])
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ('feature.marketing.ads', $1, 'prod', 'true', 1, 'active', $2, now())`,
      [tenantId, actor],
    );
}, 300_000);

afterAll(async () => {
  await app?.close();
  await platform?.close();
  await pool?.end();
  await database?.container.stop();
});

async function send(who: TestPerson, line: string, body?: unknown) {
  const [method, url] = line.split(' ') as ['GET' | 'POST' | 'PUT', string];
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: who.headers,
    ...(body ? { payload: body as Json } : {}),
  });
  bodies.push(reply.body);
  return { status: reply.statusCode, body: reply.json() as Json };
}

const pull = (at: number) =>
  pullAdConnectors({ pool, kek, internalHosts: [platform.host], now: () => new Date(at) });

const definition = (url = `${platform.url}/report?account={account}&from={from}&to={to}`) => ({
  request: { method: 'GET', url, headers: { Authorization: 'Bearer {api_key}' } },
  items: 'data.rows',
  fields: { ad_set_id: 'id', day: 'date', spend: 'cost', impressions: 'views', clicks: 'clicks' },
  spend_unit: 'toman',
});

const metrics = async () =>
  (
    await pool.query(
      `SELECT s.external_id, m.day::text, m.spend::text, m.clicks::int, m.label, m.source,
              m.updated_at FROM mktg.ad_metric m JOIN mktg.ad_set s ON s.id = m.ad_set_id
        WHERE s.ad_account_id = $1 ORDER BY s.external_id, m.day`,
      [accountId],
    )
  ).rows;

const state = async () =>
  (await pool.query('SELECT * FROM mktg.ad_connector WHERE ad_account_id = $1', [accountId]))
    .rows[0] as Json;

const pullAudits = async () =>
  Number(
    (
      await pool.query(
        "SELECT count(*) FROM logs.audit_event WHERE action = 'marketing.ad_metric.pull'",
      )
    ).rows[0]?.count,
  );

describe('T-508 ad platform connectors', () => {
  it('lets only the system admin define it; a connector that is off calls nothing', async () => {
    const made = await send(people.managerA, 'POST /marketing/ad-accounts', {
      business_unit_id: ids.unitA,
      platform: 'yektanet',
      external_id: 'yk-77',
      name: 'یکتانت نوروز',
      currency: 'IRR',
    });
    accountId = made.body['id'] as string;
    for (const external of ['s1', 's2'])
      expect(
        (
          await send(people.managerA, 'POST /marketing/ad-sets', {
            ...{ ad_account_id: accountId, campaign_id: ids.nowruz },
            ...{ external_id: external, name: `مجموعه ${external}` },
          })
        ).status,
      ).toBe(201);
    const listed = await send(admin, 'GET /marketing/ad-connectors');
    expect(listed.status).toBe(200);
    const items = listed.body['items'] as Json[];
    expect(items.map((item) => [item['id'], item['connector']])).toEqual([[accountId, null]]);
    const body = { enabled: false, definition: definition(), secrets: { api_key: SECRET } };
    const path = `PUT /marketing/ad-connectors/${accountId}`;
    expect((await send(people.managerA, path, body)).status).toBe(403);
    expect((await send(stranger, path, body)).status).toBe(404);
    const missing = { ...body, definition: definition(`${platform.url}/r?u={username}`) };
    const invalid = await send(admin, path, missing);
    expect([invalid.status, invalid.body['code']]).toEqual([422, 'INVALID_DEFINITION']);
    const saved = await send(admin, path, body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body['definition']).toMatchObject({
      secrets_set: ['api_key'],
      spend_unit: 'toman',
    });
    expect(await pull(START)).toBe(0);
    expect(platform.requests).toHaveLength(0);
  });

  it('pulls recent days with label api; a repeated pull changes nothing', async () => {
    platform.on('GET /report', {
      json: {
        data: {
          rows: [
            { id: 's1', date: '1405/09/24', cost: '1٬500', views: 900, clicks: 12 },
            { id: 's2', date: '2026-12-14', cost: 300, views: 100, clicks: 3 },
            { id: 'gone', date: '2026-12-14', cost: 1, views: 1, clicks: 1 },
            { id: 's1', date: '2026-12-01', cost: 9, views: 9, clicks: 9 },
          ],
        },
      },
    });
    const body = { enabled: true, definition: definition(), secrets: {} };
    expect((await send(admin, `PUT /marketing/ad-connectors/${accountId}`, body)).status).toBe(200);
    expect(await pull(START)).toBe(1);
    const call = platform.requests.at(-1);
    expect(call?.query).toEqual({ account: 'yk-77', from: '2026-12-13', to: '2026-12-15' });
    expect(call?.headers['authorization']).toBe(`Bearer ${SECRET}`);
    const first = await metrics();
    expect(
      first.map((row) => [row.external_id, row.day, row.spend, row.clicks, row.label, row.source]),
    ).toEqual([
      ['s1', '2026-12-15', '15000.00', 12, 'api', 'api:yektanet'],
      ['s2', '2026-12-14', '3000.00', 3, 'api', 'api:yektanet'],
    ]);
    expect(await state()).toMatchObject({
      health: 'up',
      health_detail: 'unknown_ad_sets:1',
      failures: 0,
    });
    expect(await pullAudits()).toBe(1);
    expect(await pull(START + HOUR)).toBe(0);
    expect(await pull(START + 7 * HOUR)).toBe(1);
    expect(await metrics()).toEqual(first);
    expect(await pullAudits()).toBe(1);
  });

  it('keeps the figures on a failure, shows it on the health card and backs off', async () => {
    const before = await metrics();
    platform.on('GET /report', { status: 500, json: { error: 'down' } });
    const failedAt = START + 14 * HOUR;
    expect(await pull(failedAt)).toBe(1);
    expect(await state()).toMatchObject({ health: 'down', health_detail: '500', failures: 1 });
    expect(await pull(failedAt + 10 * 60_000)).toBe(0);
    platform.on('GET /report', { json: { data: { nothing: true } } });
    expect(await pull(failedAt + 16 * 60_000)).toBe(1);
    const card = ((await send(admin, 'GET /marketing/ad-connectors')).body['items'] as Json[])[0];
    expect(card?.['connector']).toMatchObject({
      health: 'down',
      health_detail: 'invalid_answer',
      failures: 2,
    });
    const retry = Date.parse(String((card?.['connector'] as Json)['retry_at']));
    expect(retry - (failedAt + 16 * 60_000)).toBe(30 * 60_000);
    expect(await metrics()).toEqual(before);
  });

  it('tests a definition without saving and refuses private addresses', async () => {
    const before = await metrics();
    const path = `POST /marketing/ad-connectors/${accountId}/test`;
    expect((await send(people.managerA, path)).status).toBe(403);
    expect((await send(stranger, path)).status).toBe(404);
    expect((await send(admin, path)).body).toEqual({ ok: false, detail: 'invalid_answer' });
    // The test pulls up to yesterday of the real clock (no injected clock in the API).
    const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(
      Date.now() - 86_400_000,
    );
    const row = { id: 's2', date: yesterday, cost: 7, views: 1, clicks: 1 };
    platform.on('GET /report', { json: { data: { rows: [row] } } });
    const ok = await send(admin, path);
    expect(ok.body).toMatchObject({ ok: true, rows: 1, unknown: 0 });
    expect(await metrics()).toEqual(before);
    // A new host does not get the stored key: it must be typed again.
    const put = `PUT /marketing/ad-connectors/${accountId}`;
    const moved = { enabled: true, definition: definition('https://127.0.0.1:9/report') };
    const refused = await send(admin, put, { ...moved, secrets: {} });
    expect([refused.status, refused.body['code']]).toEqual([422, 'INVALID_DEFINITION']);
    expect((await send(admin, put, { ...moved, secrets: { api_key: SECRET } })).status).toBe(200);
    expect((await send(admin, path)).body).toEqual({ ok: false, detail: 'address_not_allowed' });
  });

  it('never shows the secret in a response, a log line or an audit row', async () => {
    const audits = await pool.query(
      'SELECT changes::text FROM logs.audit_event WHERE tenant_id = $1',
      [tenant],
    );
    expect(audits.rows.length).toBeGreaterThan(0);
    for (const text of [...bodies, ...logs, ...audits.rows.map((row) => String(row.changes))])
      expect(text.includes(SECRET)).toBe(false);
    expect(JSON.stringify(await state()).includes(SECRET)).toBe(false);
  });
});
