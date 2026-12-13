// @integration — T-545 review: what enabling a plugin may grant and what it writes, on the real
// permission matrix with a stub Keycloak (the realm round trip is in plugins.integration.test.ts).
// A team-scoped iam.role.manage holder is refused; iam, admin and sensitive permissions are refused
// with an audited 403; a Keycloak failure writes nothing; a later approval narrows the service role
// and its binding; a changed manifest or a deleted team makes a request stale; disable expires a
// waiting request; service roles are never offered to people; the client-removal consumer removes
// a client only while the plugin is still disabled.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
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
import type { FastifyInstance, InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { iamRoutes } from './modules/iam/index.ts';
import {
  onPluginDisabled,
  PLUGIN_DISABLED_EVENT,
  pluginClientId,
  pluginRoutes,
  type PluginDirectory,
} from './modules/plugins/index.ts';
import { deliverLatest } from './test-support/plugins.ts';

disableRyukOnWindows();
const PLUGIN = 'acme.lead-sync';
const ROLE = `service.plugin.${PLUGIN}`;
const MANIFEST = ['support.case.view', 'support.case.close', 'crm.lead.export'];

let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let tenant: string;
let teams: { own: string; gone: string };
let people: { first: TestPerson; second: TestPerson; teamAdmin: TestPerson };
const keycloak = { down: false, saved: [] as string[], removed: [] as string[] };
const directory: PluginDirectory = {
  async savePluginClient(client) {
    if (keycloak.down) throw new Error('Keycloak is down');
    keycloak.saved.push(client.clientId);
  },
  async removePluginClient(clientId) {
    keycloak.removed.push(clientId);
  },
};

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  tenant = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lavin', 'لاوین')", [
    tenant,
  ]);
  const unit = await one(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'فروش') RETURNING id",
    [tenant],
  );
  const team = (name: string) =>
    one(
      'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
      [tenant, unit, name],
    );
  teams = { own: await team('تیم ۱'), gone: await team('تیم ۲') };
  const admin = (scope: { scope?: { type: 'team'; id: string } } = {}) =>
    createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin', ...scope });
  people = {
    first: await admin(),
    second: await admin(),
    teamAdmin: await admin({ scope: { type: 'team', id: teams.own } }),
  };
  const jwk = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', kid: 'k', alg: 'ES256', use: 'sig' };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest, client_jwk)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, $4)`,
    [
      PLUGIN,
      `sha256:${'b'.repeat(64)}`,
      JSON.stringify({ name: 'همگام‌سازی سرنخ', permissions: MANIFEST }),
      JSON.stringify(jwk),
    ],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  pool = new pg.Pool(database.app);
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
    modules: [
      pluginRoutes({ pool, audit, directory }),
      iamRoutes({ pool, audit, directory: null }),
    ],
  });
}, 600_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
}, 120_000);

const as = (who: TestPerson, options: InjectOptions) =>
  app.inject({ ...options, url: `/api/v1${String(options.url)}`, headers: who.headers });
const enable = (who: TestPerson, payload: object) =>
  as(who, { method: 'POST', url: `/admin/plugins/${PLUGIN}/enable`, payload });
const approve = (who: TestPerson, requestId: string) =>
  as(who, { method: 'POST', url: `/admin/plugins/requests/${requestId}/approve` });
const disable = () => as(people.first, { method: 'POST', url: `/admin/plugins/${PLUGIN}/disable` });
const asked = async (payload: object) => {
  const response = await enable(people.first, payload);
  expect(response.statusCode).toBe(202);
  return response.json().request_id as string;
};
const requestStatus = async (id: string) =>
  (await pool.query('SELECT status FROM auth.change_request WHERE id = $1', [id])).rows[0]?.status;

/** The plugin's service role: its permissions and the bindings of its client. */
async function serviceGrant() {
  const permissions = await pool.query<{ key: string }>(
    `SELECT rp.permission_key AS key FROM auth.role r JOIN auth.role_permission rp ON rp.role_id = r.id
      WHERE r.tenant_id = $1 AND r.key = $2 ORDER BY rp.permission_key`,
    [tenant, ROLE],
  );
  const bindings = await pool.query(
    `SELECT scope_type::text, scope_id FROM auth.role_binding
      WHERE tenant_id = $1 AND principal_type = 'service' AND principal_id = $2`,
    [tenant, pluginClientId(PLUGIN, tenant)],
  );
  return { permissions: permissions.rows.map((row) => row.key), bindings: bindings.rows };
}

const team = (id: string) => ({ scope_type: 'team', scope_id: id });
const wide = { scope_type: 'tenant', scope_id: null };

describe('T-545 plugin grants', () => {
  it('refuses a team-scoped iam.role.manage holder', async () => {
    const listed = await as(people.teamAdmin, { method: 'GET', url: '/admin/plugins' });
    expect(listed.statusCode).toBe(403);
    const asking = await enable(people.teamAdmin, { permissions: [MANIFEST[0]], ...wide });
    expect(asking.statusCode).toBe(403);
  });

  it('refuses a sensitive permission with an audited 403', async () => {
    const refused = await enable(people.first, { permissions: ['crm.lead.export'], ...wide });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'PERMISSION_NOT_ALLOWED' });
    const denied = await pool.query(
      "SELECT entity_id FROM logs.audit_event WHERE outcome = 'denied' AND actor_id = $1",
      [people.first.id],
    );
    expect(denied.rows).toEqual([{ entity_id: PLUGIN }]);
  });

  it('writes nothing when Keycloak fails, then grants exactly the approved permissions', async () => {
    const requestId = await asked({ permissions: MANIFEST.slice(0, 2), ...team(teams.own) });
    keycloak.down = true;
    const failed = await approve(people.second, requestId);
    keycloak.down = false;
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toMatchObject({ code: 'DIRECTORY_UNAVAILABLE' });
    expect(await requestStatus(requestId)).toBe('pending');
    expect(await serviceGrant()).toEqual({ permissions: [], bindings: [] });
    const events = await pool.query("SELECT 1 FROM evnt.outbox WHERE event_type LIKE 'plugin.%'");
    expect(events.rowCount).toBe(0);

    expect((await approve(people.second, requestId)).statusCode).toBe(200);
    expect(keycloak.saved).toEqual([pluginClientId(PLUGIN, tenant)]);
    expect(await serviceGrant()).toEqual({
      permissions: ['support.case.close', 'support.case.view'],
      bindings: [{ scope_type: 'team', scope_id: teams.own }],
    });
  });

  it('never offers the service role to people', async () => {
    const role = await one('SELECT id FROM auth.role WHERE tenant_id = $1 AND key = $2', [
      tenant,
      ROLE,
    ]);
    const url = `/admin/users/${people.second.id}/roles`;
    const view = (await as(people.first, { method: 'GET', url })).json();
    const keys = (view.choices.roles as { key: string }[]).map((choice) => choice.key);
    expect(keys.some((key) => key.startsWith('service.'))).toBe(false);
    const put = await app.inject({
      method: 'PUT',
      url: `/api/v1${url}`,
      headers: { ...people.first.headers, 'if-match': view.etag },
      payload: { bindings: [{ role_id: role, ...wide }] },
    });
    expect(put.json()).toMatchObject({ code: 'UNKNOWN_ROLE' });
    const mapping = { group_ref: 'lavin-sales', role_id: role, ...wide };
    const mapped = await as(people.first, {
      method: 'POST',
      url: '/admin/group-mappings',
      payload: mapping,
    });
    expect(mapped.json()).toMatchObject({ code: 'UNKNOWN_ROLE' });
  });

  it('a later approval narrows the role and moves the binding', async () => {
    const requestId = await asked({ permissions: [MANIFEST[0]], ...wide });
    expect((await approve(people.second, requestId)).statusCode).toBe(200);
    expect(await serviceGrant()).toEqual({
      permissions: ['support.case.view'],
      bindings: [{ scope_type: 'tenant', scope_id: null }],
    });
  });

  it('a deleted team or a changed manifest makes the request stale', async () => {
    const forGone = await asked({ permissions: [MANIFEST[0]], ...team(teams.gone) });
    await pool.query('DELETE FROM orgs.team WHERE id = $1', [teams.gone]);
    expect((await approve(people.second, forGone)).json()).toMatchObject({ code: 'REQUEST_STALE' });
    expect(await requestStatus(forGone)).toBe('expired');

    const forClose = await asked({ permissions: [MANIFEST[1]], ...wide });
    await pool.query(
      `UPDATE conf.plugin SET manifest = jsonb_set(manifest, '{permissions}', '["support.case.view"]')
        WHERE id = $1`,
      [PLUGIN],
    );
    expect((await approve(people.second, forClose)).json()).toMatchObject({
      code: 'REQUEST_STALE',
    });
    expect((await serviceGrant()).permissions).toEqual(['support.case.view']);
  });

  it('disable expires a waiting request; the consumer removes the client only while disabled', async () => {
    const waiting = await asked({ permissions: [MANIFEST[0]], ...team(teams.own) });
    expect((await disable()).statusCode).toBe(200);
    expect(await requestStatus(waiting)).toBe('expired');
    expect((await approve(people.second, waiting)).statusCode).toBe(404);
    expect(await serviceGrant()).toEqual({ permissions: [], bindings: [] });
    const audit = await pool.query(
      "SELECT changes->>'expired_request_id' AS expired FROM logs.audit_event WHERE action = 'plugin.disable'",
    );
    expect(audit.rows).toEqual([{ expired: waiting }]);

    await deliverLatest(pool, onPluginDisabled(directory), PLUGIN_DISABLED_EVENT);
    expect(keycloak.removed).toEqual([pluginClientId(PLUGIN, tenant)]);
    const again = await asked({ permissions: [MANIFEST[0]], ...wide });
    expect((await approve(people.second, again)).statusCode).toBe(200);
    await deliverLatest(pool, onPluginDisabled(directory), PLUGIN_DISABLED_EVENT);
    expect(keycloak.removed).toHaveLength(1); // a late delivery leaves the enabled plugin alone
  });
});
