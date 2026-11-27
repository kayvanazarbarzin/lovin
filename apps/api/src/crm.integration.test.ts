// @integration — T-104: /leads on real Corteza 2024.9.10 (least-privilege service account) and the
// migrated Lavin DB with the real permission matrix. AT-01 on the real endpoint: a team B lead is
// 404 for a team A manager, with an audit row. Each endpoint: allow, deny and cross-team.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  advisoryLock,
  clientCredentialsToken,
  cortezaClient,
  cortezaCrm,
  ensureCrmSchema,
  provisionServiceAccount,
} from '@lavin/crm-adapter';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startCorteza,
  startLavinDatabase,
  withClient,
  type CortezaStack,
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { crmRoutes } from './modules/crm/index.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
const [unit, teamA, teamB] = [randomUUID(), randomUUID(), randomUUID()];
let corteza: CortezaStack;
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
const people: Record<'managerA' | 'managerB' | 'agentA' | 'outsider', TestPerson> = {} as never;

async function seedOrganization() {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'crm', 'فروش')", [tenant]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'فروش')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $4, 'تیم الف'), ($1, $3, $4, 'تیم ب')",
    [tenant, teamA, teamB, unit],
  );
  const person = (role: string, team: string) =>
    createPerson(pool, issuer, { tenantId: tenant, role, teams: [team], businessUnitId: unit });
  people.managerA = await person('sales_manager', teamA);
  people.managerB = await person('sales_manager', teamB);
  people.agentA = await person('sales_agent', teamA);
  people.outsider = await person('content_creator', teamA);
  // Sales agents lack crm.contact.export, so they see phone numbers masked.
  await pool.query(
    "INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode) VALUES ($1, 'crm.contact', 'phone', 'crm.contact.export', 'mask')",
    [tenant],
  );
}

async function crmRepository() {
  const baseUrl = corteza.baseUrl;
  const admin = cortezaClient({ baseUrl, token: () => corteza.token });
  await ensureCrmSchema(admin);
  const { clientId, secret } = await provisionServiceAccount(admin, 'lavin_crm');
  const token = clientCredentialsToken({ baseUrl, clientId, secret: async () => secret });
  return cortezaCrm(cortezaClient({ baseUrl, token }), {
    namespace: 'lavin_crm',
    lock: advisoryLock(pool),
  });
}

beforeAll(async () => {
  [corteza, database] = await Promise.all([startCorteza(), startLavinDatabase()]);
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 8 });
  await seedOrganization();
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
    modules: [crmRoutes({ pool, audit, crm: await crmRepository() })],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await Promise.all([corteza?.stop(), database?.container.stop()]);
}, 120_000);

type Json = Record<string, unknown>;
/** `request` is "METHOD /path". */
const call = async (who: TestPerson, request: string, body?: Json, headers = {}) => {
  const [method = 'GET', path = ''] = request.split(' ');
  const type = method === 'PATCH' ? 'application/merge-patch+json' : 'application/json';
  const response = await app.inject({
    method: method as 'GET',
    url: '/api/v1' + path,
    headers: { ...who.headers, ...headers, ...(body ? { 'content-type': type } : {}) },
    ...(body ? { payload: JSON.stringify(body) } : {}),
  });
  return {
    status: response.statusCode,
    body: response.json() as Json,
    etag: response.headers.etag,
  };
};
const denied = async (who: TestPerson, action: string) =>
  Number(
    (
      await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM logs.audit_event WHERE tenant_id = $1 AND actor_id = $2 AND action = $3 AND outcome = 'denied'",
        [tenant, who.id, action],
      )
    ).rows[0]?.n,
  );
const leads: Record<string, Json> = {};

describe('T-104 /leads on Corteza', () => {
  it('POST: 201 with the caller as owner and team, input normalized; 403 without permission', async () => {
    const created = await call(people.agentA, 'POST /leads', {
      full_name: 'علي رضايي',
      phone: '۰۹۱۲ ۱۲۳ ۴۵۶۷',
      source: 'form',
      utm: { source: 'google', campaign: 'nowruz' },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      full_name: 'علی رضایی',
      status: 'new',
      team_id: teamA,
      owner_id: people.agentA.id,
      utm: { source: 'google', campaign: 'nowruz' },
    });
    expect(created.etag).toBe(`"${String(created.body['version'])}"`);
    leads['a'] = created.body;
    leads['b'] = (
      await call(people.managerB, 'POST /leads', { company_name: 'شرکت ب', source: 'api' })
    ).body;
    const events = await pool.query(
      "SELECT payload FROM evnt.outbox WHERE tenant_id = $1 AND event_type = 'lead.created.v1' AND aggregate_id = $2",
      [tenant, created.body['id']],
    );
    expect(events.rows[0]?.payload).toMatchObject({ team_id: teamA, source: 'form' });
    expect(
      (await call(people.outsider, 'POST /leads', { full_name: 'x', source: 'api' })).status,
    ).toBe(403);
  });

  it('GET /leads/{id} — AT-01: a team B lead is 404 + audit for team A; 403 without permission', async () => {
    const own = await call(people.managerA, `GET /leads/${String(leads['a']?.['id'])}`);
    expect(own.status).toBe(200);
    expect(own.body['phone']).toBe('09121234567');
    const before = await denied(people.managerA, 'crm.lead.view');
    const other = await call(people.managerA, `GET /leads/${String(leads['b']?.['id'])}`);
    expect(other.status).toBe(404);
    expect(await denied(people.managerA, 'crm.lead.view')).toBe(before + 1);
    expect((await call(people.managerA, `GET /leads/${randomUUID()}`)).status).toBe(404);
    expect((await call(people.outsider, `GET /leads/${String(leads['a']?.['id'])}`)).status).toBe(
      403,
    );
  });

  it('field policy: a sales agent sees the phone masked', async () => {
    const masked = await call(people.agentA, `GET /leads/${String(leads['a']?.['id'])}`);
    expect(masked.status).toBe(200);
    expect(masked.body['phone']).toBe('*******4567');
  });

  it('GET /leads: only the caller scope, filters and cursor; 403 without permission', async () => {
    await call(people.managerA, 'POST /leads', { full_name: 'دوم', source: 'manual' });
    const listed = await call(people.managerA, 'GET /leads?limit=50');
    const ids = (listed.body['items'] as Json[]).map((item) => item['id']);
    expect(ids).toContain(leads['a']?.['id']);
    expect(ids).not.toContain(leads['b']?.['id']);
    const own = await call(people.agentA, 'GET /leads');
    expect((own.body['items'] as Json[]).map((item) => item['owner_id'])).toEqual([
      people.agentA.id,
    ]);
    const first = await call(people.managerA, 'GET /leads?limit=1&sort=created_at');
    expect(first.body['next_cursor']).toEqual(expect.any(String));
    const cursor = encodeURIComponent(String(first.body['next_cursor']));
    const second = await call(
      people.managerA,
      `GET /leads?limit=1&sort=created_at&cursor=${cursor}`,
    );
    expect((second.body['items'] as Json[])[0]?.['id']).not.toBe(
      (first.body['items'] as Json[])[0]?.['id'],
    );
    const filtered = await call(people.managerA, 'GET /leads?source=form');
    expect((filtered.body['items'] as Json[]).map((item) => item['id'])).toEqual([
      leads['a']?.['id'],
    ]);
    expect((await call(people.outsider, 'GET /leads')).status).toBe(403);
  });

  it('PATCH: If-Match → 200, stale → 412, team B → 404, no permission/assign → 403', async () => {
    const path = `/leads/${String(leads['a']?.['id'])}`;
    const version = String(leads['a']?.['version']);
    const patched = await call(
      people.managerA,
      `PATCH ${path}`,
      { status: 'contacted' },
      { 'if-match': `"${version}"` },
    );
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ status: 'contacted', version: Number(version) + 1 });
    expect(patched.etag).toBe(`"${Number(version) + 1}"`);
    const stale = await call(
      people.managerA,
      `PATCH ${path}`,
      { status: 'qualified' },
      { 'if-match': `"${version}"` },
    );
    expect(stale.status).toBe(412);
    const other = `/leads/${String(leads['b']?.['id'])}`;
    expect(
      (
        await call(
          people.managerA,
          `PATCH ${other}`,
          { status: 'contacted' },
          { 'if-match': '"1"' },
        )
      ).status,
    ).toBe(404);
    expect(
      (await call(people.outsider, `PATCH ${path}`, { status: 'contacted' }, { 'if-match': '"1"' }))
        .status,
    ).toBe(403);
    const reassign = await call(
      people.agentA,
      `PATCH ${path}`,
      { owner_id: people.managerA.id },
      { 'if-match': `"${Number(version) + 1}"` },
    );
    expect(reassign.status).toBe(403);
    expect((await call(people.managerA, `PATCH ${path}`, { status: 'qualified' })).status).toBe(
      400,
    );
  });
});
