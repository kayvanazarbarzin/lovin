// @integration — AT-17 uses the production realm, a Samba AD group change and the same access token.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createAuthorizer, parseMatrix, seedMatrix } from '@lavin/authz';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startOnFreePorts,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { keycloakDirectory } from '../../../packages/http/src/index.ts';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { browserLogin } from '../../../tools/keycloak-realm/src/browser-login.ts';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { installOrganization, loginAuthorizer, syncOrganization } from './modules/orgs/index.ts';

disableRyukOnWindows();
const VALKEY =
  'valkey/valkey:8.1.12-alpine@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc';
const team = randomUUID();
let stack: RealmStack;
let database: LavinDatabase;
let pool: pg.Pool;
let cacheContainer: StartedTestContainer;
let cache: Redis;
let app: FastifyInstance;
let directory: ReturnType<typeof keycloakDirectory>;
let tenant: string;

async function startCache() {
  const password = randomBytes(24).toString('hex');
  cacheContainer = await startOnFreePorts(async () =>
    new GenericContainer(VALKEY)
      .withCommand(['valkey-server', '--requirepass', password])
      .withExposedPorts({ container: 6379, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  );
  cache = new Redis({
    host: cacheContainer.getHost(),
    port: cacheContainer.getMappedPort(6379),
    password,
    lazyConnect: true,
  });
  await cache.connect();
}

beforeAll(async () => {
  await Promise.all([
    startRealmStack().then((value) => {
      stack = value;
    }),
    startLavinDatabase().then((value) => {
      database = value;
    }),
    startCache(),
  ]);
  tenant = stack.secrets.tenantId;
  directory = keycloakDirectory({
    port: Number(new URL(stack.keycloakUrl).port),
    username: 'admin',
    password: stack.secrets.adminPassword,
  });
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  pool = new pg.Pool(database.app);
  const issuer = stack.keycloakUrl + '/realms/lavin';
  app = await buildApp({
    issuer,
    verifyToken: createTokenVerifier({
      issuer,
      jwksUrl: issuer + '/protocol/openid-connect/certs',
      audience: 'lavin-api',
    }),
    authorizer: loginAuthorizer(pool, createAuthorizer({ db: pool, cache })),
    audit: createAuditStore(pool),
    readiness: {},
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  cache?.disconnect();
  await Promise.all([stack?.stop(), database?.container.stop(), cacheContainer?.stop()]);
}, 120_000);

async function login(username: string, password: string) {
  const result = await browserLogin(
    {
      issuer: stack.keycloakUrl + '/realms/lavin',
      clientId: 'lavin-web',
      clientSecret: stack.secrets.webClientSecret,
      redirectUri: 'http://localhost:3000/auth/callback',
    },
    { username, password },
  );
  if (result.kind !== 'tokens') throw new Error('expected a Keycloak browser login');
  return { authorization: 'Bearer ' + result.accessToken };
}

async function state() {
  return (
    await pool.query(`SELECT
    (SELECT count(*)::int FROM orgs.tenant) AS tenants, (SELECT count(*)::int FROM orgs.user_profile) AS profiles,
    (SELECT count(*)::int FROM auth.role_binding) AS bindings, (SELECT count(*)::int FROM evnt.outbox WHERE event_type='authz.changed.v1') AS events,
    (SELECT count(*)::int FROM logs.audit_event) AS audits`)
  ).rows[0];
}

async function mapping(group: string, role: string, tenantId = tenant) {
  await pool.query(
    `INSERT INTO auth.group_role_mapping (tenant_id,group_ref,role_id,scope_type)
    SELECT $1,$2,id,'tenant' FROM auth.role WHERE tenant_id IS NULL AND key=$3`,
    [tenantId, group, role],
  );
}

describe('organization installation and directory sync', () => {
  it('binds the realm-local break-glass subject once and grants its real token', async () => {
    const installs = await Promise.all([
      installOrganization(pool, directory, tenant),
      installOrganization(pool, directory, tenant),
    ]);
    expect(installs.sort()).toEqual([false, true]);
    const installed = await state();
    expect(installed).toEqual({ tenants: 1, profiles: 1, bindings: 1, events: 1, audits: 1 });
    expect(await installOrganization(pool, directory, tenant)).toBe(false);
    expect(await state()).toEqual(installed);
    const headers = await login('breakglass', stack.secrets.breakGlassPassword);
    const me = await app.inject({ url: '/api/v1/me', headers });
    expect(me.statusCode).toBe(200);
    expect(me.json().permissions['admin.audit.read']).toBe('tenant');
    expect(await app.inject({ url: '/api/v1/audit/events', headers })).toMatchObject({
      statusCode: 200,
    });
    await expect(installOrganization(pool, directory, randomUUID())).rejects.toThrow(/tenant/);
  });

  it('AT-17 AD membership change reaches the API within 60 s using the original token', async () => {
    const foreign = randomUUID();
    await pool.query("INSERT INTO orgs.tenant (id,slug,name) VALUES ($1,'other','Other')", [
      foreign,
    ]);
    await mapping('CN=lavin-sales,CN=Users,DC=lavin,DC=test', 'sales_agent');
    await mapping('lavin-sales', 'security_admin');
    await mapping('/lavin-managers', 'sales_manager');
    await mapping('lavin-managers', 'super_admin', foreign);
    const headers = await login('ad.sales1', stack.secrets.adUserPassword);
    const me = async () => (await app.inject({ url: '/api/v1/me', headers })).json();
    const audit = async () =>
      (await app.inject({ url: '/api/v1/audit/events', headers })).statusCode;
    const first = await me();
    expect(first.permissions['crm.lead.view']).toBe('assigned');
    expect(await audit()).toBe(200);
    const profile = (
      await pool.query('SELECT source, last_login_at FROM orgs.user_profile WHERE id=$1', [
        first.id,
      ])
    ).rows[0];
    expect(profile.source).toBe('ad');
    expect(profile.last_login_at).toBeInstanceOf(Date);
    const unit = randomUUID();
    await pool.query("INSERT INTO orgs.business_unit (tenant_id,id,name) VALUES ($1,$2,'Unit')", [
      tenant,
      unit,
    ]);
    await pool.query(
      "INSERT INTO orgs.team (tenant_id,id,business_unit_id,name) VALUES ($1,$2,$3,'Team')",
      [tenant, team, unit],
    );
    await pool.query('INSERT INTO orgs.team_member (team_id,user_id) VALUES ($1,$2)', [
      team,
      first.id,
    ]);
    for (const args of [
      ['add', 'lavin-managers'],
      ['addmembers', 'lavin-managers', 'ad.sales1'],
      ['removemembers', 'lavin-sales', 'ad.sales1'],
    ]) {
      expect((await stack.samba.exec(['samba-tool', 'group', ...args])).exitCode).toBe(0);
    }
    const started = Date.now();
    await syncOrganization(pool, directory, tenant);
    await vi.waitFor(
      async () => {
        const current = await me();
        expect(current.permissions['crm.lead.view']).toBe('team');
        expect(current.teams).toEqual([team]);
        expect(current.permissions['admin.audit.read']).toBeUndefined();
        expect(await audit()).toBe(403);
      },
      { timeout: 58_000, interval: 250 },
    );
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(60_000);
    console.info(`AT-17 scope change visible with original token after ${elapsed} ms`);
  }, 120_000);
});
