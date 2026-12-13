// @integration — T-545 Done when (panel half), on the real permission matrix, the Valkey access
// cache and Keycloak: enabling a plugin needs a second iam.role.manage holder; approval creates the
// plugin's Keycloak client (client-jwt) and a binding with exactly the approved permissions and
// scope, so the plugin's own token gets allow / deny / cross-team answers that match; after disable
// its next call is refused and, once the `plugin.disabled.v1` consumer ran, its client is gone;
// another tenant sees and approves nothing.
import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createAuthorizer, onAuthzChanged, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startValkey,
  withClient,
  type LavinDatabase,
  type StartedValkey,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import {
  onPluginDisabled,
  PLUGIN_DISABLED_EVENT,
  pluginClientId,
  pluginRoutes,
} from './modules/plugins/index.ts';
import { supportRoutes } from './modules/support/index.ts';
import { deliverAuthzChange } from './test-support/iam.ts';
import { clientToken, deliverLatest } from './test-support/plugins.ts';

disableRyukOnWindows();
const PLUGIN = 'acme.case-sync';
const OTHER_TENANT = '5d0c1f9a-3b2e-4c6d-8e7f-9a0b1c2d3e4f';

let stack: RealmStack;
let database: LavinDatabase;
let valkey: StartedValkey;
let cache: Redis;
let pool: pg.Pool;
let app: FastifyInstance;
let authorizer: ReturnType<typeof createAuthorizer>;
let people: { first: TestPerson; second: TestPerson; system: TestPerson; foreign: TestPerson };
let tenant: string;
let teams: { own: string; other: string };
let cases: { own: string; other: string };
let pluginKey: { privateKey: KeyObject; kid: string };

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedOrganization(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  tenant = stack.secrets.tenantId;
  await pool.query(
    `INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lavin', 'لاوین'), ($2, 'other', 'دیگر')`,
    [tenant, OTHER_TENANT],
  );
  const unit = await one(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'پشتیبانی') RETURNING id",
    [tenant],
  );
  const team = (name: string) =>
    one(
      'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
      [tenant, unit, name],
    );
  teams = { own: await team('تیم ۱'), other: await team('تیم ۲') };
  const ticket = (teamId: string) =>
    one(
      `INSERT INTO care.ticket (tenant_id, title, source, team_id) VALUES ($1, 'پرونده', 'manual', $2)
       RETURNING id`,
      [tenant, teamId],
    );
  cases = { own: await ticket(teams.own), other: await ticket(teams.other) };
  const person = (tenantId: string, role: string) => createPerson(pool, issuer, { tenantId, role });
  people = {
    first: await person(tenant, 'security_admin'),
    second: await person(tenant, 'security_admin'),
    system: await person(tenant, 'system_admin'),
    foreign: await person(OTHER_TENANT, 'security_admin'),
  };
}

/** What `pnpm plugin:install` records; the private key stays with the "plugin" (this test). */
async function installPlugin() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = randomUUID();
  pluginKey = { privateKey, kid };
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };
  const manifest = {
    name: 'همگام‌سازی پرونده',
    permissions: ['support.case.view', 'support.case.close'],
  };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest, client_jwk)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, $4)`,
    [PLUGIN, `sha256:${'a'.repeat(64)}`, JSON.stringify(manifest), JSON.stringify(jwk)],
  );
}

function verifier(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  const people = createTokenVerifier(
    { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
    async () => issuer.publicKey,
  );
  const realm = `${stack.keycloakUrl}/realms/lavin`;
  const plugins = createTokenVerifier({
    issuer: realm,
    audience: 'lavin-api',
    jwksUrl: `${realm}/protocol/openid-connect/certs`,
  });
  return async (token: string) => {
    const person = await people(token);
    return person.ok ? person : plugins(token);
  };
}

beforeAll(async () => {
  [stack, database, valkey] = await Promise.all([
    startRealmStack({}, { directory: false }),
    startLavinDatabase(),
    startValkey(),
  ]);
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  pool = new pg.Pool(database.app);
  cache = new Redis({ host: valkey.host, port: valkey.port, password: valkey.password });
  authorizer = createAuthorizer({ db: pool, cache });
  const issuer = await createTestIssuer();
  await seedOrganization(issuer);
  await installPlugin();
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: verifier(issuer),
    authorizer: { access: (principal) => authorizer.access(principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      pluginRoutes({ pool, audit, directory: stack.directory }),
      supportRoutes({ pool, audit }),
    ],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  cache?.disconnect();
  await Promise.all([stack?.stop(), database?.container.stop(), valkey?.stop()]);
}, 120_000);

const call = (headers: Record<string, string>, options: InjectOptions) =>
  app.inject({ ...options, url: `/api/v1${String(options.url)}`, headers });
const as = (who: TestPerson, options: InjectOptions) => call(who.headers, options);

const pluginToken = () =>
  clientToken({
    realm: `${stack.keycloakUrl}/realms/lavin`,
    clientId: pluginClientId(PLUGIN, tenant),
    ...pluginKey,
  });

const subjectOf = (token: { authorization: string }) =>
  (
    JSON.parse(Buffer.from(token.authorization.split('.')[1] ?? '', 'base64url').toString()) as {
      sub: string;
    }
  ).sub;
const enable = (who: TestPerson, payload: object) =>
  as(who, { method: 'POST', url: `/admin/plugins/${PLUGIN}/enable`, payload });
const decide = (who: TestPerson, requestId: string, verb: 'approve' | 'reject') =>
  as(who, { method: 'POST', url: `/admin/plugins/requests/${requestId}/${verb}` });
const caseView = (headers: Record<string, string>, id: string) =>
  call(headers, { method: 'GET', url: `/cases/${id}` });

describe('T-545 plugin enable / disable', () => {
  it('only a tenant-wide iam.role.manage holder manages plugins; never iam/admin or undeclared permissions', async () => {
    expect((await as(people.system, { method: 'GET', url: '/admin/plugins' })).statusCode).toBe(
      403,
    );
    const listed = await as(people.first, { method: 'GET', url: '/admin/plugins' });
    expect(listed.json().plugins).toMatchObject([{ id: PLUGIN, tenant: null, pending: null }]);
    const tenantWide = { scope_type: 'tenant', scope_id: null };
    const forbidden = await enable(people.first, {
      permissions: ['iam.role.manage'],
      ...tenantWide,
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ code: 'PERMISSION_NOT_ALLOWED' });
    const undeclared = await enable(people.first, {
      permissions: ['crm.lead.view'],
      ...tenantWide,
    });
    expect(undeclared.json()).toMatchObject({ code: 'PERMISSION_NOT_DECLARED' });
    const unknownTeam = {
      permissions: ['support.case.view'],
      scope_type: 'team',
      scope_id: randomUUID(),
    };
    expect((await enable(people.first, unknownTeam)).json()).toMatchObject({
      code: 'UNKNOWN_SCOPE',
    });
  });

  it('needs a second admin, then answers only within the approved permission and team', async () => {
    const grant = { permissions: ['support.case.view'], scope_type: 'team', scope_id: teams.own };
    const asked = await enable(people.first, grant);
    expect(asked.statusCode).toBe(202);
    const requestId = asked.json().request_id as string;
    expect((await enable(people.second, grant)).json()).toMatchObject({ code: 'REQUEST_PENDING' });
    expect((await decide(people.first, requestId, 'approve')).statusCode).toBe(403);
    expect((await decide(people.foreign, requestId, 'approve')).statusCode).toBe(404);
    expect(await pluginToken()).toBeNull(); // no Keycloak client before the second approval

    const approved = await decide(people.second, requestId, 'approve');
    expect(approved.json()).toEqual({ status: 'applied', request_id: requestId });
    const token = await pluginToken();
    if (!token) throw new Error('the plugin got no token after approval');
    expect((await caseView(token, cases.own)).statusCode).toBe(200);
    expect((await caseView(token, cases.other)).statusCode).toBe(404);
    const close = await call(token, { method: 'POST', url: `/cases/${cases.own}/close` });
    expect(close.statusCode).toBe(403); // declared, but not approved
    expect((await call(token, { method: 'GET', url: '/admin/plugins' })).statusCode).toBe(403);

    const view = (await as(people.first, { method: 'GET', url: '/admin/plugins' })).json();
    expect(view.plugins[0].tenant).toMatchObject({ enabled: true, ...grant });
    const foreign = (await as(people.foreign, { method: 'GET', url: '/admin/plugins' })).json();
    expect(foreign.plugins[0]).toMatchObject({ tenant: null, pending: null });
    const events = await pool.query(
      "SELECT event_type FROM evnt.outbox WHERE aggregate_type = 'plugin_tenant' ORDER BY occurred_at",
    );
    expect(events.rows.map((row) => row.event_type)).toEqual([
      'plugin.enabled.v1',
      'authz.changed.v1',
    ]);
  });

  it('a later approval updates the client in place (same service account), here to tenant-wide', async () => {
    const before = await pluginToken();
    const grant = { permissions: ['support.case.view'], scope_type: 'tenant', scope_id: null };
    const requestId = (await enable(people.second, grant)).json().request_id as string;
    expect((await decide(people.first, requestId, 'approve')).statusCode).toBe(200);
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM conf.plugin_tenant WHERE tenant_id = $1 AND plugin_id = $2',
      [tenant, PLUGIN],
    );
    await deliverAuthzChange(pool, onAuthzChanged(authorizer), rows[0]?.id ?? '');
    const after = await pluginToken();
    if (!before || !after) throw new Error('the plugin lost its token');
    expect(subjectOf(after)).toBe(subjectOf(before));
    expect((await caseView(after, cases.other)).statusCode).toBe(200);
  });

  it('after disable the next call is refused and the client is gone', async () => {
    const token = await pluginToken();
    if (!token) throw new Error('the plugin has no token');
    const disabled = await as(people.first, {
      method: 'POST',
      url: `/admin/plugins/${PLUGIN}/disable`,
    });
    expect(disabled.json()).toEqual({ status: 'applied', request_id: null });
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM conf.plugin_tenant WHERE tenant_id = $1 AND plugin_id = $2',
      [tenant, PLUGIN],
    );
    await deliverAuthzChange(pool, onAuthzChanged(authorizer), rows[0]?.id ?? '');
    expect((await caseView(token, cases.own)).statusCode).toBe(403);
    expect(await pluginToken()).not.toBeNull(); // the client goes with the consumer, after commit
    await deliverLatest(pool, onPluginDisabled(stack.directory), PLUGIN_DISABLED_EVENT);
    expect(await pluginToken()).toBeNull();
    const again = await as(people.first, {
      method: 'POST',
      url: `/admin/plugins/${PLUGIN}/disable`,
    });
    expect(again.json()).toMatchObject({ code: 'PLUGIN_NOT_ENABLED' });
    const audit = await pool.query(
      "SELECT action FROM logs.audit_event WHERE entity_type = 'plugin' ORDER BY seq",
    );
    expect(audit.rows.map((row) => row.action)).toEqual([
      'plugin.enable',
      'plugin.approve',
      'plugin.enable',
      'plugin.approve',
      'plugin.disable',
    ]);
  });

  it('a request can be withdrawn by its requester', async () => {
    const grant = { permissions: ['support.case.view'], scope_type: 'tenant', scope_id: null };
    const asked = await enable(people.second, grant);
    const requestId = asked.json().request_id as string;
    const rejected = await decide(people.second, requestId, 'reject');
    expect(rejected.json()).toEqual({ status: 'rejected', request_id: requestId });
    expect((await decide(people.first, requestId, 'approve')).statusCode).toBe(404);
  });
});
