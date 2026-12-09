// @integration — T-321 short links on a migrated DB with the real permission matrix: a link of a
// touchpoint carries normalized UTM; the public redirect answers 302 and stores one click row
// (bot flag only), 404 for unknown codes and 429 past the per-address limit (the address taken
// from X-Forwarded-For of the trusted web relay). The tenant setting changes the printed base.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import { CATALOG, kekFromBytes } from '@lavin/settings';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes } from './modules/marketing/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0';
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
const people: Record<'admin' | 'managerA' | 'managerB' | 'viewerA', TestPerson> = {} as never;
const ids = { unitA: '', unitB: '', teamA: '', campaign: '', touchpoint: '' };

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'sl', 'لینک')", [tenant]);
  const insert = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const unitSql = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  ids.unitA = await insert(unitSql, [tenant, 'واحد الف']);
  ids.unitB = await insert(unitSql, [tenant, 'واحد ب']);
  ids.teamA = await insert(
    'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, ids.unitA, 'تیم الف'],
  );
  const unitPerson = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  people.managerA = await unitPerson('marketing_manager', ids.unitA);
  people.managerB = await unitPerson('marketing_manager', ids.unitB);
  people.viewerA = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'viewer',
    businessUnitId: ids.unitA,
    teams: [ids.teamA],
  });
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seed(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    trustedProxies: ['127.0.0.1'],
    modules: [
      marketingRoutes({ pool, audit, webUrl: 'https://crm.example.ir/' }),
      settingsRoutes({ pool, audit, definitions: CATALOG, kek: kekFromBytes(randomBytes(32)) }),
    ],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

type Request = { method: 'GET' | 'POST' | 'PUT'; url: string; payload?: object; ifMatch?: string };
const call = (who: TestPerson, request: Request) =>
  app.inject({
    method: request.method,
    url: `/api/v1${request.url}`,
    headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
    ...(request.payload ? { payload: request.payload } : {}),
  });

const visit = (code: string, headers: Record<string, string> = { 'user-agent': BROWSER }) =>
  app.inject({ method: 'GET', url: `/api/v1/public/marketing/links/${code}`, headers });

async function clicks(code: string) {
  const { rows } = await pool.query<{ is_bot: boolean }>(
    `SELECT c.is_bot FROM mktg.link_click c JOIN mktg.short_link s ON s.id = c.short_link_id
      WHERE s.code = $1 ORDER BY c.id`,
    [code],
  );
  return rows.map((row) => row.is_bot);
}

const period = { starts_at: '2027-01-01T00:00:00+03:30', ends_at: '2027-03-01T00:00:00+03:30' };

async function plan() {
  const workspace = await call(people.managerA, {
    method: 'POST',
    url: '/marketing/workspaces',
    payload: { business_unit_id: ids.unitA, name: 'نوروز', ...period },
  });
  const campaign = await call(people.managerA, {
    method: 'POST',
    url: '/campaigns',
    payload: {
      workspace_id: workspace.json()['id'],
      name: 'Nowruz  Sale',
      team_id: ids.teamA,
      ...period,
    },
  });
  ids.campaign = String(campaign.json()['id']);
  const touchpoint = await call(people.managerA, {
    method: 'POST',
    url: `/campaigns/${ids.campaign}/touchpoints`,
    payload: { channel: 'bale', utm: { medium: ' Social Post ', content: 'بنر يك' } },
  });
  expect(touchpoint.json()).toMatchObject({ utm: { medium: 'social_post', content: 'بنر_یک' } });
  ids.touchpoint = String(touchpoint.json()['id']);
}

const linksUrl = () => `/campaigns/${ids.campaign}/touchpoints/${ids.touchpoint}/short-links`;

describe('T-321 short links', () => {
  let code = '';
  let target = '';

  it('creates a link with the touchpoint UTM over the defaults, printed on the web URL', async () => {
    await plan();
    const created = await call(people.managerA, {
      method: 'POST',
      url: linksUrl(),
      payload: { target_url: 'https://shop.example.ir/nowruz?ref=x&utm_source=old' },
    });
    expect(created.statusCode).toBe(201);
    code = String(created.json()['code']);
    target = String(created.json()['target_url']);
    expect(code).toMatch(/^[0-9A-Za-z]{8}$/);
    expect(created.json()).toMatchObject({
      url: `https://crm.example.ir/l/${code}`,
      utm: { source: 'bale', medium: 'social_post', campaign: 'nowruz_sale', content: 'بنر_یک' },
    });
    const query = new URL(target).searchParams;
    expect(Object.fromEntries(query)).toEqual({
      ref: 'x',
      utm_source: 'bale',
      utm_medium: 'social_post',
      utm_campaign: 'nowruz_sale',
      utm_content: 'بنر_یک',
    });
    const events = await pool.query(
      "SELECT 1 FROM evnt.outbox WHERE aggregate_id = $1 AND event_type = 'marketing.short_link.created.v1'",
      [created.json()['id']],
    );
    expect(events.rowCount).toBe(1);
  });

  it('redirects with 302 and stores one click; bots are flagged, unknown codes are 404', async () => {
    const response = await visit(code);
    expect(response.statusCode).toBe(302);
    expect(response.headers['location']).toBe(target);
    expect(await clicks(code)).toEqual([false]);
    expect((await visit(code, { 'user-agent': 'TelegramBot (like TwitterBot)' })).statusCode).toBe(
      302,
    );
    expect((await visit(code, { 'user-agent': 'curl/8.5.0' })).statusCode).toBe(302);
    expect(await clicks(code)).toEqual([false, true, true]);
    expect((await visit('Zz99Zz99')).statusCode).toBe(404);
    expect((await visit('not-a-code')).statusCode).toBe(404);
    const listed = await call(people.viewerA, { method: 'GET', url: linksUrl() });
    expect(listed.json()['items']).toMatchObject([{ code, clicks: 1, bot_clicks: 2 }]);
  });

  it('refuses a burst from one address with 429 and keeps other addresses working', async () => {
    const from = (address: string) => ({ 'user-agent': BROWSER, 'x-forwarded-for': address });
    for (let index = 0; index < 60; index += 1) {
      expect((await visit('Zz99Zz99', from('203.0.113.7'))).statusCode).toBe(404);
    }
    const limited = await visit(code, from('203.0.113.7'));
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect((await visit(code, from('203.0.113.8'))).statusCode).toBe(302);
    expect(await clicks(code)).toHaveLength(4);
  });

  it('keeps links inside the campaign scope: other unit 404 + audit, viewer cannot create', async () => {
    const other = await call(people.managerB, { method: 'GET', url: linksUrl() });
    expect(other.statusCode).toBe(404);
    const denied = await pool.query(
      "SELECT 1 FROM logs.audit_event WHERE actor_id = $1 AND outcome = 'denied'",
      [people.managerB.id],
    );
    expect(denied.rowCount).toBe(1);
    const payload = { target_url: 'https://shop.example.ir/' };
    const viewer = await call(people.viewerA, { method: 'POST', url: linksUrl(), payload });
    expect(viewer.statusCode).toBe(403);
    const ftp = await call(people.managerA, {
      method: 'POST',
      url: linksUrl(),
      payload: { target_url: 'ftp://files.example.ir/' },
    });
    expect(ftp.statusCode).toBe(400);
  });

  it('prints new and old links on the base the admin sets; old codes still redirect', async () => {
    const key = 'marketing.short_link_base_url';
    const set = await call(people.admin, {
      method: 'PUT',
      url: `/admin/settings/${key}`,
      payload: { value: 'https://lvn.example.ir' },
      ifMatch: '"0"',
    });
    expect(set.statusCode).toBe(200);
    const listed = await call(people.managerA, { method: 'GET', url: linksUrl() });
    expect(listed.json()['items']).toMatchObject([{ url: `https://lvn.example.ir/l/${code}` }]);
    expect((await visit(code)).statusCode).toBe(302);
  });
});
