// @integration — T-345 identity settings against the Samba test AD (the `stack:up:ad` image) and
// Keycloak with the production realm. A wrong bind password fails the test and nothing reaches
// Keycloak; the right one, after a second approver, creates the AD provider and the sync imports
// the AD users. Re-running keycloak-config-cli (what every `stack:up` does) keeps those values.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import type { EventEnvelope } from '@lavin/events';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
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
import {
  startRealmStack,
  TEST_AD,
  type RealmStack,
} from '../../../tools/keycloak-realm/src/stack.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import {
  identityTests,
  onIdentityChanged,
  syncDirectoryWhenDue,
  type IdentityDeps,
} from './modules/iam/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';

disableRyukOnWindows();
const kek = kekFromBytes(Buffer.alloc(32, 7));
let stack: RealmStack;
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let deps: IdentityDeps;
let people: Record<'superAdmin' | 'systemAdmin' | 'securityAdmin', TestPerson>;

beforeAll(async () => {
  [stack, database] = await Promise.all([
    startRealmStack({}, { directory: false }),
    startLavinDatabase(),
  ]);
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  pool = new pg.Pool(database.app);
  await syncDefinitions(pool, CATALOG);
  const tenantId = stack.secrets.tenantId;
  await pool.query(`INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lavin', 'لاوین')`, [
    tenantId,
  ]);
  const issuer = await createTestIssuer();
  const person = (role: string) => createPerson(pool, issuer, { tenantId, role });
  people = {
    superAdmin: await person('super_admin'),
    systemAdmin: await person('system_admin'),
    securityAdmin: await person('security_admin'),
  };
  deps = { pool, kek, directory: stack.directory, tenantId };
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit: createAuditStore(pool),
    readiness: {},
    issuer: issuer.issuer,
    modules: [
      settingsRoutes({
        pool,
        audit: createAuditStore(pool),
        kek,
        definitions: CATALOG,
        testActions: identityTests(deps),
      }),
    ],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await Promise.all([stack?.stop(), database?.container.stop()]);
}, 120_000);

function call(who: TestPerson, options: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = options;
  const headers = { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) };
  return app.inject({ ...rest, url: `/api/v1${String(options.url)}`, headers });
}
const ldap = (url = TEST_AD.url) => ({
  enabled: true,
  url,
  bind_dn: TEST_AD.bindDn,
  users_dn: TEST_AD.usersDn,
  groups_dn: TEST_AD.groupsDn,
});
const storeBindPassword = (value: string) =>
  call(people.systemAdmin, {
    method: 'PUT',
    url: '/admin/secrets/identity.ldap_bind_password',
    payload: { value },
  });

/** Proposes `value`, has the security admin approve it, then delivers the activation event. */
async function activate(key: string, value: unknown, author: TestPerson) {
  const pending = await call(author, {
    method: 'PUT',
    url: `/admin/settings/${key}`,
    payload: { value },
    ifMatch: '"0"',
  });
  expect(pending.statusCode, pending.body).toBe(202);
  const { version } = pending.json() as { version: number };
  const approved = await call(people.securityAdmin, {
    method: 'POST',
    url: `/admin/settings/${key}/approve`,
    payload: { version },
  });
  expect(approved.json()).toMatchObject({ status: 'active' });
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT id AS event_id, event_type, schema_version, tenant_id, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
       FROM evnt.outbox WHERE event_type = 'setting.changed.v1' AND payload->>'key' = $1`,
    [key],
  );
  expect(rows).toHaveLength(1);
  const client = await pool.connect();
  try {
    await onIdentityChanged(deps)(rows[0] as EventEnvelope, client);
  } finally {
    client.release();
  }
}

const adProviders = async () =>
  (await stack.directory.providers()) as { id: string; config: Record<string, string[]> }[];

describe('T-345 identity settings', () => {
  it('a wrong bind password or an unknown server fails the test; nothing reaches Keycloak', async () => {
    expect((await storeBindPassword(`${stack.secrets.bindPassword}-wrong`)).statusCode).toBe(200);
    const refused = await call(people.systemAdmin, {
      method: 'PUT',
      url: '/admin/settings/identity.ldap',
      payload: { value: ldap() },
      ifMatch: '"0"',
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'SETTING_TEST_FAILED' });
    const test = (value: unknown) =>
      call(people.systemAdmin, {
        method: 'POST',
        url: '/admin/settings/identity.ldap/test',
        payload: { value },
      });
    expect((await test(ldap())).json()).toEqual({ ok: false, reason: 'ldap_bind_failed' });
    const unknown = await test(ldap('ldaps://nowhere.lavin.test:636'));
    expect(unknown.json()).toEqual({ ok: false, reason: 'ldap_unreachable' });
    expect(await adProviders()).toEqual([]);
  });

  it('admin OTP: only IAM may switch it; activation binds the OTP flow', async () => {
    const denied = await call(people.systemAdmin, {
      method: 'PUT',
      url: '/admin/settings/identity.admin_otp',
      payload: { value: true },
      ifMatch: '"0"',
    });
    expect(denied.statusCode).toBe(403);
    await activate('identity.admin_otp', true, people.superAdmin);
    expect(await stack.directory.browserFlow()).toBe('lavin-browser-admin-otp');
  });

  it('the right password, once approved, creates the AD provider; stack:up keeps it; the sync imports AD users', async () => {
    expect((await storeBindPassword(stack.secrets.bindPassword)).statusCode).toBe(200);
    await activate('identity.ldap', ldap(), people.systemAdmin);
    const adValues = {
      enabled: ['true'],
      connectionUrl: [TEST_AD.url],
      bindDn: [TEST_AD.bindDn],
      usersDn: [TEST_AD.usersDn],
    };
    const [before] = await adProviders();
    expect(before?.config).toMatchObject(adValues);

    await stack.applyRealm();

    const [after] = await adProviders();
    expect(after?.id).toBe(before?.id);
    expect(after?.config).toMatchObject(adValues);
    expect(await stack.directory.browserFlow()).toBe('lavin-browser-admin-otp');
    // Last: the sync also retires the test people, who exist only in Lavin, not in Keycloak.
    // It succeeding proves the stored bind password survived the re-import too.
    const synced = await syncDirectoryWhenDue(deps, 0);
    expect(synced).toBeGreaterThan(0);
    const { rows } = await pool.query<{ username: string }>(
      'SELECT username FROM orgs.user_profile WHERE tenant_id = $1',
      [deps.tenantId],
    );
    expect(rows.map((row) => row.username)).toContain('ad.sales1');
    // Not due again before `identity.sync_interval` (default one hour) has passed.
    expect(await syncDirectoryWhenDue(deps, synced, synced + 60_000)).toBe(synced);
  });
});
