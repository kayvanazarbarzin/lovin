// Security sweep (T-417): the API with every module (contract-modules.ts) on a migrated database,
// real token checks against a test issuer, and the people of two tenants: an attacker tenant (a
// user without any role, an administrator holding every permission) and a victim tenant (its
// administrator and a member) with one row of every resource (sweep-seed.ts).
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { kekFromBytes } from '@lavin/settings';
import { createPerson, createTestIssuer, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { contractModules } from '../contract-modules.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { startMigratedDatabase } from './database.ts';
import { seedVictim } from './sweep-seed.ts';

/** Template roles of the sweep: every permission of the matrix at tenant scope, and none. */
async function seedRoles(pool: pg.Pool) {
  await pool.query(
    `INSERT INTO auth.role (tenant_id, key, name_fa, is_template)
     VALUES (NULL, 'sweep_all', 'همه', true), (NULL, 'sweep_none', 'هیچ', true)`,
  );
  await pool.query(
    `INSERT INTO auth.role_permission (role_id, permission_key, effect, default_scope)
     SELECT r.id, p.key, 'allow', 'tenant' FROM auth.role r CROSS JOIN auth.permission p
      WHERE r.tenant_id IS NULL AND r.key = 'sweep_all'`,
  );
}

async function seedTenant(pool: pg.Pool, slug: string) {
  const [tenant, unit, team] = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [tenant, slug]);
  await pool.query('INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, $3)', [
    tenant,
    unit,
    'واحد',
  ]);
  await pool.query(
    'INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, $4)',
    [tenant, team, unit, 'تیم'],
  );
  return { tenant, unit, team };
}

async function person(
  pool: pg.Pool,
  issuer: TestIssuer,
  org: { tenant: string; unit: string; team: string },
  role: string,
) {
  return createPerson(pool, issuer, {
    tenantId: org.tenant,
    role,
    teams: [org.team],
    businessUnitId: org.unit,
  });
}

export interface SweepPeople {
  nobody: TestPerson;
  attacker: TestPerson;
  owner: TestPerson;
}

export async function startSweepApp() {
  const issuer = await createTestIssuer();
  const { database, pool } = await startMigratedDatabase(8);
  await seedRoles(pool);
  const [attackerOrg, victimOrg] = [
    await seedTenant(pool, 'attacker'),
    await seedTenant(pool, 'victim'),
  ];
  const people: SweepPeople = {
    nobody: await person(pool, issuer, attackerOrg, 'sweep_none'),
    attacker: await person(pool, issuer, attackerOrg, 'sweep_all'),
    owner: await person(pool, issuer, victimOrg, 'sweep_all'),
  };
  const member = await person(pool, issuer, victimOrg, 'sweep_none');
  const ids = await seedVictim(pool, { ...victimOrg, owner: people.owner.id, member: member.id });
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
    features: { enabled: async () => true }, // every flag on: sweep authz behind each (T-501)
    modules: contractModules({
      pool,
      audit,
      kek: kekFromBytes(randomBytes(32)),
      unreachableEngines: true,
    }),
  });
  await app.ready();
  const stop = async () => {
    await Promise.all([app.close(), pool.end()]);
    await database.container.stop();
  };
  return { app, pool, people, ids, stop };
}

export type SweepApp = Awaited<ReturnType<typeof startSweepApp>>;
