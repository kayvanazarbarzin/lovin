// Test support for the /leads integration tests (not exported): the CRM API on real Corteza
// 2024.9.10 (least-privilege service account) and a migrated Lavin DB with the real permission
// matrix; two teams of one business unit, a manager per team, an agent and an outsider of team A.
import { randomBytes, randomUUID } from 'node:crypto';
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
import { CATALOG, isFeatureEnabled, kekFromBytes, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  MIGRATIONS_DIR,
  startCorteza,
  startLavinDatabase,
  withClient,
  type CortezaStack,
  type TestIssuer,
  type TestPerson,
} from '@lavin/test-kit';
import type { CrmRepository } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { crmRoutes } from '../modules/crm/index.ts';
import { dealAmountLocked } from '../modules/sales/index.ts';
import { settingsRoutes } from '../modules/settings/index.ts';

export type Json = Record<string, unknown>;
type Role = 'managerA' | 'managerB' | 'agentA' | 'outsider';
const ROLES: Record<Role, [role: string, team: 'a' | 'b']> = {
  managerA: ['sales_manager', 'a'],
  managerB: ['sales_manager', 'b'],
  agentA: ['sales_agent', 'a'],
  outsider: ['content_creator', 'a'],
};

async function seedOrganization(pool: pg.Pool, issuer: TestIssuer) {
  const [tenant, unit, teamA, teamB] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'crm', 'فروش')", [tenant]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'فروش')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $4, 'تیم الف'), ($1, $3, $4, 'تیم ب')",
    [tenant, teamA, teamB, unit],
  );
  const people = {} as Record<Role, TestPerson>;
  for (const [key, [role, team]] of Object.entries(ROLES) as [Role, [string, 'a' | 'b']][]) {
    const teams = [team === 'a' ? teamA : teamB];
    people[key] = await createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      teams,
      businessUnitId: unit,
    });
  }
  // Sales agents lack crm.contact.export, so they see phone numbers masked.
  await pool.query(
    "INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode) VALUES ($1, 'crm.contact', 'phone', 'crm.contact.export', 'mask')",
    [tenant],
  );
  return { tenant, teamA, teamB, people };
}

async function crmRepository(corteza: CortezaStack, pool: pg.Pool) {
  const baseUrl = corteza.baseUrl;
  const admin = cortezaClient({ baseUrl, token: () => corteza.token });
  await ensureCrmSchema(admin);
  const { clientId, secret } = await provisionServiceAccount(admin, 'lavin_crm');
  const token = clientCredentialsToken({ baseUrl, clientId, secret: async () => secret });
  const client = cortezaClient({ baseUrl, token });
  const crm = cortezaCrm(client, { namespace: 'lavin_crm', lock: advisoryLock(pool) });
  return { client, crm };
}

async function migratedDatabase() {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  return database;
}

/** `call(who, "METHOD /path", body?, headers?)` through `app.inject`; `headers` win. */
function caller(app: Awaited<ReturnType<typeof buildApp>>) {
  return async (who: TestPerson, request: string, body?: Json, headers = {}) => {
    const [method = 'GET', path = ''] = request.split(' ');
    const type = method === 'PATCH' ? 'application/merge-patch+json' : 'application/json';
    const response = await app.inject({
      method: method as 'GET',
      url: '/api/v1' + path,
      headers: { ...who.headers, ...(body ? { 'content-type': type } : {}), ...headers },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    const etag = response.headers.etag;
    const media = String(response.headers['content-type'] ?? '');
    const parsed = (media.includes('json') ? response.json() : {}) as Json;
    return {
      status: response.statusCode,
      body: parsed,
      etag,
      type: media,
      bytes: response.rawPayload,
    };
  };
}

/** Extra API modules mounted next to the CRM routes (e.g. meetings, which read the CRM). */
type ExtraModules = (deps: {
  pool: pg.Pool;
  audit: ReturnType<typeof createAuditStore>;
  crm: CrmRepository;
}) => FastifyPluginAsyncZod[];

export async function startCrmApi(extraModules: ExtraModules = () => []) {
  const issuer = await createTestIssuer();
  const [corteza, database] = await Promise.all([startCorteza(), migratedDatabase()]);
  const pool = new pg.Pool({ ...database.app, max: 8 });
  const org = await seedOrganization(pool, issuer);
  const audit = createAuditStore(pool);
  const projection = { ...(await crmRepository(corteza, pool)), pool, tenantId: org.tenant };
  await syncDefinitions(pool, CATALOG);
  const app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    modules: [
      crmRoutes({ pool, audit, crm: projection.crm, amountLocked: dealAmountLocked(pool) }),
      settingsRoutes({ pool, audit, definitions: CATALOG, kek: kekFromBytes(randomBytes(32)) }),
      ...extraModules({ pool, audit, crm: projection.crm }),
    ],
  });
  const call = caller(app);
  const denied = async (who: TestPerson, action: string) => {
    const { rows } = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM logs.audit_event WHERE tenant_id = $1 AND actor_id = $2 AND action = $3 AND outcome = 'denied'",
      [org.tenant, who.id, action],
    );
    return Number(rows[0]?.n);
  };
  const stop = async () => {
    await app.close();
    await pool.end();
    await Promise.all([corteza.stop(), database.container.stop()]);
  };
  return { ...org, pool, call, denied, stop, projection, issuer };
}

export type CrmApi = Awaited<ReturnType<typeof startCrmApi>>;
