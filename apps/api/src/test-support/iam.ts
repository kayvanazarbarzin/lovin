// Seed of the T-346 iam integration test (not exported): tenant A (the realm stack's) with the
// break-glass account installed and the test AD synced, a unit with one team, admins, a team
// sales manager and agent; tenant B with its own security admin.
import type { EventEnvelope, EventHandler } from '@lavin/events';
import { createPerson, type TestIssuer, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import type { RealmStack } from '../../../../tools/keycloak-realm/src/stack.ts';
import { installOrganization, syncOrganization } from '../modules/orgs/index.ts';

type Role = 'superAdmin' | 'securityAdmin' | 'systemAdmin' | 'salesManager' | 'salesAgent';

export interface IamSeed {
  tenant: string;
  team: string;
  people: Record<Role, TestPerson>;
  foreignAdmin: TestPerson;
  /** An AD-synced profile (Keycloak knows its subject). */
  adUser: { id: string; sub: string };
}

const OTHER_TENANT = '0b3f6c2e-5a1d-4c7e-9f20-6d8a1b2c3d4e';

async function one(pool: pg.Pool, sql: string, values: unknown[]) {
  return String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
}

/** Tenant A with break-glass installed and the test AD synced, and tenant B. */
async function seedTenants(pool: pg.Pool, stack: RealmStack) {
  const tenant = stack.secrets.tenantId;
  await pool.query(
    `INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lavin', 'لاوین'), ($2, 'other', 'دیگر')`,
    [tenant, OTHER_TENANT],
  );
  await installOrganization(pool, stack.directory, tenant);
  // The sync retires profiles Keycloak does not know: create the test people after it.
  await syncOrganization(pool, stack.directory, tenant);
  const { rows } = await pool.query<{ id: string; keycloak_sub: string }>(
    "SELECT id, keycloak_sub FROM orgs.user_profile WHERE tenant_id = $1 AND username = 'ad.sales1'",
    [tenant],
  );
  return { tenant, adUser: { id: rows[0]?.id ?? '', sub: rows[0]?.keycloak_sub ?? '' } };
}

export async function seedIamTenants(input: {
  pool: pg.Pool;
  stack: RealmStack;
  issuer: TestIssuer;
}): Promise<IamSeed> {
  const { pool, issuer } = input;
  const { tenant, adUser } = await seedTenants(pool, input.stack);
  const unit = await one(
    pool,
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'فروش') RETURNING id",
    [tenant],
  );
  const team = await one(
    pool,
    "INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, 'تیم ۱') RETURNING id",
    [tenant, unit],
  );
  const person = (role: string, teams: string[] = []) =>
    createPerson(pool, issuer, { tenantId: tenant, role, teams });
  const people = {
    superAdmin: await person('super_admin'),
    securityAdmin: await person('security_admin'),
    systemAdmin: await person('system_admin'),
    salesManager: await person('sales_manager', [team]),
    salesAgent: await person('sales_agent', [team]),
  };
  const foreignAdmin = await createPerson(pool, issuer, {
    tenantId: OTHER_TENANT,
    role: 'security_admin',
  });
  return { tenant, team, people, foreignAdmin, adUser };
}

/** Delivers the newest `authz.changed.v1` of this user's bindings to a consumer handler. */
export async function deliverAuthzChange(pool: pg.Pool, handler: EventHandler, userId: string) {
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT id AS event_id, event_type, schema_version, tenant_id, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
       FROM evnt.outbox WHERE event_type = 'authz.changed.v1' AND aggregate_id = $1
      ORDER BY occurred_at DESC LIMIT 1`,
    [userId],
  );
  const event = rows[0];
  if (!event) throw new Error('no authz.changed.v1 for this user');
  const client = await pool.connect();
  try {
    await handler(event, client);
  } finally {
    client.release();
  }
}
