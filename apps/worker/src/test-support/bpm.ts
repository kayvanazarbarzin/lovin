// Test support for the P0 process tests (not exported): Flowable 7.2, Corteza 2024.9 behind the real
// Core API over HTTP (crm module, migrated DB, real permission matrix), the worker's service
// principal `lavin-worker`, and a runner that drives user tasks step by step.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import {
  buildApp,
  createAuditStore,
  createTokenVerifier,
  crmRoutes,
  salesRoutes,
} from '@lavin/api';
import { kekFromBytes } from '@lavin/settings';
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
  MIGRATIONS_DIR,
  startCorteza,
  startLavinDatabase,
  withClient,
  type CortezaStack,
  type TestIssuer,
} from '@lavin/test-kit';
import type { FlowableClient } from '@lavin/workflow-facade';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';

export async function migratedDatabase() {
  const database = await startLavinDatabase();
  const csv = resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv');
  const matrix = parseMatrix(await readFile(csv, 'utf8'));
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  return database;
}

/** Tenant with one sales team, a manager and an agent; `lavin-worker` bound as a service. */
async function seedPeople(pool: pg.Pool, issuer: TestIssuer) {
  const [tenant, unit, team] = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'bpm', 'فرایند')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'فروش')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'فروش')",
    [tenant, team, unit],
  );
  const otherTeam = randomUUID();
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'دوم')",
    [tenant, otherTeam, unit],
  );
  const person = (role: string, teamId = team) =>
    createPerson(pool, issuer, { tenantId: tenant, role, teams: [teamId], businessUnitId: unit });
  // Test binding only; the production role of the worker's service account is an owner decision.
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'service', 'lavin-worker', id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant],
  );
  return {
    tenant,
    team,
    manager: await person('sales_manager'),
    agent: await person('sales_agent'),
    otherManager: await person('sales_manager', otherTeam),
    outsider: await person('content_creator'),
  };
}

async function crmRepository(corteza: CortezaStack, pool: pg.Pool) {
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

/** The Core API with the crm module, listening on a free port. */
export async function startCoreApi(pool: pg.Pool) {
  const issuer = await createTestIssuer();
  const corteza = await startCorteza();
  const org = await seedPeople(pool, issuer);
  const audit = createAuditStore(pool);
  const crm = await crmRepository(corteza, pool);
  const app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      crmRoutes({ pool, audit, crm }),
      salesRoutes({ pool, audit, crm, kek: kekFromBytes(randomBytes(32)) }),
    ],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const serviceToken = () =>
    issuer.token('service-account-lavin-worker', {
      tenant_id: org.tenant,
      principal_type: 'service',
      azp: 'lavin-worker',
    });
  const stop = async () => {
    await app.close();
    await corteza.stop();
  };
  return { ...org, crm, baseUrl, serviceToken, stop };
}

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error('timed out');
}

/** Completes the named user tasks in order, then returns the end events the instance reached. */
export async function runProcess(
  flowable: FlowableClient,
  start: { key: string; variables: Record<string, unknown> },
  steps: ReadonlyArray<readonly [task: string, variables: Record<string, unknown>]>,
) {
  const instance = await flowable.start(start.key, start.variables);
  for (const [task, variables] of steps) {
    const open = await waitFor(async () =>
      (await flowable.tasks(instance.id)).find((item) => item.taskDefinitionKey === task),
    );
    await flowable.complete(open.id, variables);
  }
  const ended = await waitFor(async () => {
    const ends = await flowable.endEvents(instance.id);
    return ends.length ? ends : undefined;
  });
  return { instance, ended };
}

export { waitFor };
