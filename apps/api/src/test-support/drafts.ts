// Test stack of the draft integration test (T-315): a migrated DB, one tenant with units A and B,
// a brand and an image asset in A (and an image in B), people with the real matrix roles, and the
// content API.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { contentRoutes } from '../modules/content/index.ts';
import { startMigratedDatabase } from './database.ts';

type Role = 'managerA' | 'creatorA' | 'creator2A' | 'approverA' | 'managerB' | 'viewerA';
export type DraftIds = Record<'unitA' | 'unitB' | 'brandA' | 'asset' | 'assetB', string>;
type Issuer = Awaited<ReturnType<typeof createTestIssuer>>;

async function seed(pool: pg.Pool, issuer: Issuer, tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'dr', 'پیش‌نویس')", [
    tenant,
  ]);
  const one = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const unit = 'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id';
  const ids = {
    unitA: await one(unit, [tenant, 'واحد الف']),
    unitB: await one(unit, [tenant, 'واحد ب']),
  };
  const brandA = await one(
    'INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, ids.unitA, 'برند الف'],
  );
  const person = (role: string, unitId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      businessUnitId: unitId,
      scope: { type: 'business_unit', id: unitId },
    });
  const people: Record<Role, TestPerson> = {
    managerA: await person('marketing_manager', ids.unitA),
    creatorA: await person('content_creator', ids.unitA),
    creator2A: await person('content_creator', ids.unitA),
    approverA: await person('brand_approver', ids.unitA),
    managerB: await person('marketing_manager', ids.unitB),
    viewerA: await person('viewer', ids.unitA),
  };
  const asset = `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, 'image', 'پوستر', $3) RETURNING id`;
  const assets = {
    asset: await one(asset, [tenant, ids.unitA, people.managerA.id]),
    assetB: await one(asset, [tenant, ids.unitB, people.managerB.id]),
  };
  return { ids: { ...ids, brandA, ...assets } as DraftIds, people };
}

export async function startDraftStack() {
  const started = await startMigratedDatabase(6);
  const pool = started.pool;
  const issuer = await createTestIssuer();
  const { ids, people } = await seed(pool, issuer, randomUUID());
  const audit = createAuditStore(pool);
  const app = await buildApp({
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
  const stop = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
  return { pool, app, ids, people, stop };
}
