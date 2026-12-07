// @integration — T-311 brands on a migrated DB with the real permission matrix: a brand manager of
// unit A creates and reads unit A's brand; a unit-A user cannot read unit B's brand (404 + audit);
// an analyst (no `content.brand.view`) gets 403; a second brand for a unit is 409; a stale If-Match
// is 412. Each change writes `content.brand.changed.v1` with the brand's version. GET /brands/units
// offers only units in the manage scope without a brand (T-312b).
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { contentRoutes } from './modules/content/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
const units = { a: '', b: '' };
const people: Record<'managerA' | 'managerB' | 'creatorA' | 'analyst', TestPerson> = {} as never;

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'cn', 'محتوا')", [tenant]);
  const unit = async (name: string) => {
    const { rows } = await pool.query<{ id: string }>(
      'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
      [tenant, name],
    );
    return String(rows[0]?.id);
  };
  units.a = await unit('واحد الف');
  units.b = await unit('واحد ب');
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  people.managerA = await person('marketing_manager', units.a);
  people.managerB = await person('marketing_manager', units.b);
  people.creatorA = await person('content_creator', units.a);
  people.analyst = await person('analyst', units.a);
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
    modules: [contentRoutes({ pool, audit })],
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

const call = (
  who: TestPerson,
  request: { method: 'GET' | 'POST' | 'PATCH'; path: string; payload?: object; ifMatch?: string },
) =>
  app.inject({
    method: request.method,
    url: `/api/v1/brands${request.path}`,
    headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
    ...(request.payload ? { payload: request.payload } : {}),
  });

const create = (who: TestPerson, unitId: string, name: string) =>
  call(who, { method: 'POST', path: '', payload: { business_unit_id: unitId, name } });

async function brandEvents(brandId: string) {
  const { rows } = await pool.query<{ aggregate_version: string; name: string }>(
    `SELECT aggregate_version, payload->>'name' AS name FROM evnt.outbox
      WHERE event_type = 'content.brand.changed.v1' AND aggregate_id = $1 ORDER BY aggregate_version`,
    [brandId],
  );
  return rows.map((row) => ({ version: Number(row.aggregate_version), name: row.name }));
}

describe('brands', () => {
  let brandA = '';
  let brandB = '';

  const openUnits = async (who: TestPerson) => {
    const response = await call(who, { method: 'GET', path: '/units' });
    expect(response.statusCode).toBe(200);
    return response.json<{ items: { id: string; name: string }[] }>().items;
  };

  it('lists the units in the manage scope that have no brand yet (T-312b)', async () => {
    expect(await openUnits(people.managerA)).toEqual([{ id: units.a, name: 'واحد الف' }]);
    expect(await openUnits(people.managerB)).toEqual([{ id: units.b, name: 'واحد ب' }]);
    expect((await call(people.creatorA, { method: 'GET', path: '/units' })).statusCode).toBe(403);
  });

  it('lets the unit A brand manager create and read the unit A brand', async () => {
    const created = await create(people.managerA, units.a, 'برند الف');
    expect(created.statusCode).toBe(201);
    expect(created.headers['etag']).toBe('"1"');
    brandA = String(created.json()['id']);
    expect(created.json()).toMatchObject({
      business_unit_id: units.a,
      name: 'برند الف',
      version: 1,
    });
    const read = await call(people.managerA, { method: 'GET', path: `/${brandA}` });
    expect(read.statusCode).toBe(200);
    expect(read.json()['name']).toBe('برند الف');
    expect(await brandEvents(brandA)).toEqual([{ version: 1, name: 'برند الف' }]);
  });

  it('refuses a unit outside the manage scope with 403', async () => {
    const refused = await create(people.managerA, units.b, 'برند ب');
    expect(refused.statusCode).toBe(403);
  });

  it('hides the unit B brand from unit A users (404 + audit)', async () => {
    const created = await create(people.managerB, units.b, 'برند ب');
    expect(created.statusCode).toBe(201);
    brandB = String(created.json()['id']);
    const hidden = await call(people.creatorA, { method: 'GET', path: `/${brandB}` });
    expect(hidden.statusCode).toBe(404);
    const { rows } = await pool.query(
      `SELECT 1 FROM logs.audit_event WHERE action = 'content.brand.view' AND outcome = 'denied'
          AND entity_id = $1 AND actor_id = $2`,
      [brandB, people.creatorA.id],
    );
    expect(rows).toHaveLength(1);
    const list = await call(people.creatorA, { method: 'GET', path: '' });
    expect(list.json()['items'].map((brand: { id: string }) => brand.id)).toEqual([brandA]);
  });

  it('gives an analyst without content.brand.view 403', async () => {
    expect((await call(people.analyst, { method: 'GET', path: '' })).statusCode).toBe(403);
    expect((await call(people.analyst, { method: 'GET', path: `/${brandA}` })).statusCode).toBe(
      403,
    );
  });

  it('no longer offers a unit once it has a brand', async () => {
    expect(await openUnits(people.managerA)).toEqual([]);
  });

  it('refuses a second brand for one business unit with 409', async () => {
    const second = await create(people.managerA, units.a, 'برند دوم');
    expect(second.statusCode).toBe(409);
    expect(second.json()['code']).toBe('BRAND_EXISTS');
  });

  it('renames under If-Match and refuses a stale version with 412', async () => {
    const patch = (ifMatch: string, name: string) =>
      call(people.managerA, { method: 'PATCH', path: `/${brandA}`, payload: { name }, ifMatch });
    const renamed = await patch('"1"', 'برند تازه');
    expect(renamed.statusCode).toBe(200);
    expect(renamed.headers['etag']).toBe('"2"');
    const stale = await patch('"1"', 'برند کهنه');
    expect(stale.statusCode).toBe(412);
    expect(
      (await call(people.managerA, { method: 'GET', path: `/${brandA}` })).json()['name'],
    ).toBe('برند تازه');
    expect(await brandEvents(brandA)).toEqual([
      { version: 1, name: 'برند الف' },
      { version: 2, name: 'برند تازه' },
    ]);
    const other = await call(people.managerA, {
      method: 'PATCH',
      path: `/${brandB}`,
      payload: { name: 'x' },
      ifMatch: '"1"',
    });
    expect(other.statusCode).toBe(404);
  });
});
