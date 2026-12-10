// T-348 harness: a migrated DB with the real matrix, two tenants, one person per role of interest
// and an app with /admin/organization, /admin/users (scope filter check) and GET /me.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { activateVersion, CATALOG, insertVersion, settingRef } from '@lavin/settings';
import { createPerson, createTestIssuer, withClient, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { iamRoutes } from '../modules/iam/index.ts';
import { loginAuthorizer, organizationRoutes, weekStart } from '../modules/orgs/index.ts';
import { startMigratedDatabase } from './database.ts';

type Issuer = Awaited<ReturnType<typeof createTestIssuer>>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const ROLES = {
  superAdmin: 'super_admin',
  systemAdmin: 'system_admin',
  securityAdmin: 'security_admin',
  salesAgent: 'sales_agent',
  manager: 'sales_manager',
  outsider: 'viewer',
} as const;
export type Who = keyof typeof ROLES;

async function seed(pool: pg.Pool, issuer: Issuer, tenants: { tenant: string; foreign: string }) {
  for (const [id, slug] of [
    [tenants.tenant, 'org'],
    [tenants.foreign, 'other'],
  ] as const)
    await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, 'سازمان')", [
      id,
      slug,
    ]);
  const people = {} as Record<Who, TestPerson>;
  for (const [who, role] of Object.entries(ROLES) as [Who, string][])
    people[who] = await createPerson(pool, issuer, { tenantId: tenants.tenant, role });
  const foreignAdmin = await createPerson(pool, issuer, {
    tenantId: tenants.foreign,
    role: 'super_admin',
  });
  return { people, foreignAdmin };
}

function startApp(pool: pg.Pool, issuer: Issuer) {
  const audit = createAuditStore(pool);
  return buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: loginAuthorizer(pool, {
      access: async (principal, beforeLoad) => {
        await beforeLoad?.();
        return loadAccess(pool, principal);
      },
      invalidate: async () => undefined,
    }),
    audit,
    readiness: {},
    issuer: issuer.issuer,
    resolveWeekStart: (access) => weekStart(pool, access.tenantId),
    modules: [organizationRoutes({ pool, audit }), iamRoutes({ pool, audit, directory: null })],
  });
}

export async function startOrganizationHarness() {
  const tenants = { tenant: randomUUID(), foreign: randomUUID() };
  const started = await startMigratedDatabase(6);
  const pool = started.pool;
  const issuer = await createTestIssuer();
  const { people, foreignAdmin } = await seed(pool, issuer, tenants);
  const app = await startApp(pool, issuer);
  const definition = CATALOG.find((item) => item.key === 'org.week_start');
  if (!definition) throw new Error('org.week_start missing from the catalog');
  const setWeekStart = (value: string) =>
    withClient(started.database.app, async (tx) => {
      const ref = settingRef(definition, tenants.tenant, 'prod');
      const actorId = people.superAdmin.id;
      const version = await insertVersion(tx, ref, { value, actorId, status: 'draft' });
      await activateVersion(tx, ref, version.id, { from: 'draft', replaced: 'superseded' });
    });
  const call = (who: TestPerson, method: Method, url: string, payload?: object) =>
    app.inject({ method, url: `/api/v1${url}`, headers: who.headers, ...(payload && { payload }) });
  /** PUT a calendar with `If-Match: "<version>"`. */
  const putCalendar = (who: TestPerson, id: string, payload: object, version: number) =>
    app.inject({
      method: 'PUT',
      url: `/api/v1/admin/organization/calendars/${id}`,
      headers: { ...who.headers, 'if-match': `"${version}"` },
      payload,
    });
  const stop = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
  return { ...tenants, pool, people, foreignAdmin, setWeekStart, call, putCalendar, stop };
}
