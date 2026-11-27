// @integration — RBAC acceptance tests on the real permission matrix and API guard.
// AT-01: a team A agent asking for a team B lead gets 404 (same answer as a missing lead), the
// refusal is audited, and nothing about the lead leaks. The endpoint is a sample module that reads
// with scopeFilter exactly as feature modules must. AT-08: a marketing manager calling the secret
// API is refused server-side, even when also given an admin role by mistake.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, scopeFilter, seedMatrix } from '@lavin/authz';
import { CATALOG, kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { sendDenied } from './deny.ts';
import { createAuditStore, type AuditStore } from './modules/audit/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
const other = randomUUID();
const unit = randomUUID();
const [teamA, teamB] = [randomUUID(), randomUUID()];
const leads = { a: randomUUID(), b: randomUUID() };
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;

/** Sample feature endpoint: scoped read, out of scope → audited 404 (backend rules). */
function sampleLeads(db: pg.Pool, audit: AuditStore): FastifyPluginAsyncZod {
  return async (api) => {
    api.get(
      '/samples/leads/:id',
      {
        config: { permission: 'crm.lead.view' },
        schema: { params: z.object({ id: z.guid() }) },
      },
      async (request, reply) => {
        if (!request.access) throw new Error('permission guard did not run');
        const scope = scopeFilter(request.access, 'crm.lead.view', {
          columns: {
            tenant: 'tenant_id',
            businessUnit: 'business_unit_id',
            team: 'team_id',
            assignee: 'assignee_id',
            owner: 'owner_id',
          },
          firstParameter: 2,
        });
        const { rows } = await db.query(
          `SELECT id, title FROM public.sample_lead WHERE id = $1 AND ${scope.text}`,
          [request.params.id, ...scope.values],
        );
        if (rows[0]) return rows[0];
        return sendDenied(audit, request, reply, { status: 404, action: 'crm.lead.view' });
      },
    );
  };
}

async function setUpOrganization() {
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'یک'), ($2, 'two', 'دو')",
    [tenant, other],
  );
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'فروش')", [
    tenant,
    unit,
  ]);
  await pool.query(
    `INSERT INTO orgs.team (tenant_id, id, business_unit_id, name)
     VALUES ($1, $2, $4, 'تیم الف'), ($1, $3, $4, 'تیم ب')`,
    [tenant, teamA, teamB, unit],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
    await client.query(`CREATE TABLE public.sample_lead (
      id uuid PRIMARY KEY, tenant_id uuid NOT NULL, business_unit_id uuid, team_id uuid,
      assignee_id uuid, owner_id uuid, title text NOT NULL);
      GRANT SELECT, INSERT ON public.sample_lead TO lavin_app`);
  });
  pool = new pg.Pool(database.app);
  await setUpOrganization();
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
    modules: [
      sampleLeads(pool, audit),
      settingsRoutes({ pool, audit, kek: kekFromBytes(randomBytes(32)), definitions: CATALOG }),
    ],
  });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

async function denials(correlationId: string) {
  const { rows } = await pool.query(
    `SELECT actor_id, action, entity_id, outcome FROM logs.audit_event WHERE correlation_id = $1`,
    [correlationId],
  );
  return rows;
}

describe('AT-01 team isolation on a scoped read', () => {
  let agentA: TestPerson;
  let agentB: TestPerson;
  let managerA: TestPerson;

  beforeAll(async () => {
    const member = (role: string, team: string) =>
      createPerson(pool, issuer, { tenantId: tenant, role, teams: [team], businessUnitId: unit });
    [agentA, agentB, managerA] = await Promise.all([
      member('sales_agent', teamA),
      member('sales_agent', teamB),
      member('sales_manager', teamA),
    ]);
    await pool.query(
      `INSERT INTO public.sample_lead (id, tenant_id, business_unit_id, team_id, assignee_id, title)
       VALUES ($1, $3, $4, $5, $6, 'Lead A — شرکت الف'), ($2, $3, $4, $7, $8, 'Lead B — محرمانه')`,
      [leads.a, leads.b, tenant, unit, teamA, agentA.id, teamB, agentB.id],
    );
  });

  const read = (who: TestPerson, id: string) =>
    app.inject({ url: '/api/v1/samples/leads/' + id, headers: who.headers });

  it('team A agent reading the team B lead → 404 + audit, indistinguishable from a missing lead', async () => {
    expect((await read(agentA, leads.a)).json()).toEqual({
      id: leads.a,
      title: 'Lead A — شرکت الف',
    });
    const foreign = await read(agentA, leads.b);
    const missing = await read(agentA, randomUUID());
    expect(foreign.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    const shape = (body: Record<string, unknown>) => ({ ...body, correlation_id: '-' });
    expect(shape(foreign.json())).toEqual(shape(missing.json()));
    expect(foreign.body).not.toContain('محرمانه');
    expect(foreign.body).not.toContain(teamB);
    expect(foreign.body).not.toContain(agentB.id);
    expect(await denials(foreign.json().correlation_id)).toEqual([
      { actor_id: agentA.id, action: 'crm.lead.view', entity_id: leads.b, outcome: 'denied' },
    ]);
  });

  it('team scope sees its own team only; another tenant sees nothing', async () => {
    expect((await read(managerA, leads.a)).statusCode).toBe(200);
    expect((await read(managerA, leads.b)).statusCode).toBe(404);
    expect((await read(agentB, leads.b)).statusCode).toBe(200);
    const foreignAdmin = await createPerson(pool, issuer, { tenantId: other, role: 'super_admin' });
    expect((await read(foreignAdmin, leads.a)).statusCode).toBe(404);
  });
});

describe('AT-08 secret API refused for a marketing manager', () => {
  const rotate = (who: TestPerson) =>
    app.inject({
      method: 'PUT',
      url: '/api/v1/admin/secrets/call.pbx_ami_password',
      headers: who.headers,
      payload: { value: 'pbx-' + randomBytes(8).toString('hex') },
    });

  it('403 + audit for the role, and explicit deny beats an admin role given by mistake', async () => {
    const marketing = await createPerson(pool, issuer, {
      tenantId: tenant,
      role: 'marketing_manager',
    });
    const refused = await rotate(marketing);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('AUTHZ_DENIED');
    expect(await denials(refused.json().correlation_id)).toEqual([
      {
        actor_id: marketing.id,
        action: 'admin.secrets.rotate',
        entity_id: 'call.pbx_ami_password',
        outcome: 'denied',
      },
    ]);
    await pool.query(
      `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
       SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = 'system_admin'`,
      [tenant, marketing.id],
    );
    expect((await rotate(marketing)).statusCode).toBe(403);
    const stored = await pool.query('SELECT 1 FROM conf.secret_ref');
    expect(stored.rowCount).toBe(0);
    const systemAdmin = await createPerson(pool, issuer, {
      tenantId: tenant,
      role: 'system_admin',
    });
    expect((await rotate(systemAdmin)).statusCode).toBe(200);
  });
});
