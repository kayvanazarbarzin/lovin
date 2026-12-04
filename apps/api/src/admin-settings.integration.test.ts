// @integration — T-017 (AT-02/E2E-05 partial) API side of the admin settings UI: a connection test
// without storing, a change that runs the test, the version history, and a sales agent who can
// neither read nor call any admin settings route.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { CATALOG, kekFromBytes, syncDefinitions, type SettingDefinition } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type TestPerson as Person,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const issuer = await createTestIssuer();
const KEY = 'channels.bale_api_url';
const definitions: SettingDefinition[] = [
  ...CATALOG,
  {
    key: KEY,
    valueType: 'url',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    testAction: 'channels.test_connection',
    requiredPermission: 'admin.settings.change',
    labelFa: 'نشانی API بله',
  },
];
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let admin: Person;
let approver: Person;
let agent: Person;

function call(who: Person, options: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = options;
  return app.inject({
    ...rest,
    url: '/api/v1' + String(options.url),
    headers: { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) },
  });
}

const test = (who: Person, value: unknown) =>
  call(who, { method: 'POST', url: `/admin/settings/${KEY}/test`, payload: { value } });
const change = (who: Person, value: unknown, ifMatch: string) =>
  call(who, { method: 'PUT', url: '/admin/settings/' + KEY, payload: { value }, ifMatch });
const history = (who: Person) => call(who, { url: `/admin/settings/${KEY}/versions` });

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'one', 'یک')", [tenant]);
  await syncDefinitions(pool, definitions);
  const person = (role: string) => createPerson(pool, issuer, { tenantId: tenant, role });
  [admin, approver, agent] = await Promise.all([
    person('system_admin'),
    person('security_admin'),
    person('sales_agent'),
  ]);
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
        kek: kekFromBytes(Buffer.alloc(32, 7)),
        definitions,
        testActions: {
          'channels.test_connection': async ({ value }) =>
            String(value).includes('unreachable')
              ? { ok: false, reason: 'connection_refused' }
              : { ok: true },
        },
      }),
    ],
  });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('admin settings UI contract', () => {
  it('admin tests a connection, changes the setting with its test and sees the history', async () => {
    const listed = await call(admin, { url: '/admin/settings?namespace=channels' });
    const ours = listed.json<{ key: string }[]>().filter((entry) => entry.key === KEY);
    expect(ours).toEqual([expect.objectContaining({ key: KEY, has_test: true })]);
    expect((await test(admin, 'https://unreachable.test')).json()).toEqual({
      ok: false,
      reason: 'connection_refused',
    });
    expect((await test(admin, 'not a url')).statusCode).toBe(422);
    expect((await test(admin, 'https://tapi.bale.ai')).json()).toEqual({ ok: true });
    const noHook = await call(admin, {
      method: 'POST',
      url: '/admin/settings/org.locale/test',
      payload: { value: 'en' },
    });
    expect(noHook.json()).toMatchObject({ code: 'SETTING_TEST_UNAVAILABLE' });
    expect((await history(admin)).json()).toEqual([]);
    expect((await change(admin, 'https://tapi.bale.ai', '"0"')).statusCode).toBe(200);
    expect((await change(admin, 'https://unreachable.test', '"1"')).statusCode).toBe(422);
    expect((await change(admin, 'https://bale.example', '"1"')).statusCode).toBe(200);
    const entries = (await history(approver)).json() as Record<string, unknown>[];
    expect(entries.map((entry) => [entry['version'], entry['status'], entry['value']])).toEqual([
      [3, 'active', 'https://bale.example'],
      [2, 'failed', 'https://unreachable.test'],
      [1, 'superseded', 'https://tapi.bale.ai'],
    ]);
    expect(entries[0]).toMatchObject({
      actor_id: admin.id,
      approved_by: null,
      created_at: expect.any(String),
      activated_at: expect.any(String),
    });
    expect(entries[1]).toMatchObject({ activated_at: null });
    expect((await call(admin, { url: '/admin/settings/org.nothing/versions' })).statusCode).toBe(
      404,
    );
  });

  it('a sales agent can neither read nor call admin settings routes (audited denials)', async () => {
    const responses = await Promise.all([
      call(agent, { url: '/admin/settings' }),
      history(agent),
      test(agent, 'https://tapi.bale.ai'),
      change(agent, 'https://tapi.bale.ai', '"3"'),
      call(agent, {
        method: 'POST',
        url: `/admin/settings/${KEY}/approve`,
        payload: { version: 3 },
      }),
      call(agent, {
        method: 'POST',
        url: `/admin/settings/${KEY}/rollback`,
        payload: { to_version: 1 },
      }),
      call(agent, { method: 'PUT', url: '/admin/secrets/x.y', payload: { value: 'v' } }),
    ]);
    expect(responses.map((response) => response.statusCode)).toEqual(Array(7).fill(403));
    const denied = await pool.query(
      "SELECT count(*)::int AS n FROM logs.audit_event WHERE actor_id = $1 AND outcome = 'denied'",
      [agent.id],
    );
    expect(denied.rows[0].n).toBe(7);
    expect(await currentVersion()).toBe(3);
  });
});

async function currentVersion() {
  const { rows } = await pool.query<{ version: number }>(
    "SELECT version FROM conf.value WHERE key = $1 AND status = 'active'",
    [KEY],
  );
  return rows[0]?.version;
}
