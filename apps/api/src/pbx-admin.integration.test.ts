// @integration — T-219 PBX admin API on a migrated database with the real permission matrix, a real
// Asterisk 20 test PBX and a running cti-gateway runtime. An admin adds a second PBX: the connection
// test runs in the gateway, passes, and once enabled the gateway connects (status `connected`). A
// failing test of a new version keeps the previous configuration running (AT-14). With
// `cti.connection_test_mode = api` the API tests by itself. A non-admin gets 403 on every route; AMI
// accounts never appear in responses, audit rows or events.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { startCtiRuntime } from '@lavin/cti-gateway';
import { CONNECTION_TEST_MODE_KEY, kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startTestPbx,
  type StartedTestPbx,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { ctiRoutes } from './modules/cti/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const tenant = randomUUID();
let pool: pg.Pool;
let pbx: StartedTestPbx;
let app: Awaited<ReturnType<typeof buildApp>>;
let runtime: ReturnType<typeof startCtiRuntime>;
let close: () => Promise<void>;
let admin: TestPerson;
let operator: TestPerson;
let connectionId: string;

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'pbx', 'PBX')", [tenant]);
  // PBX-1 already exists (disabled), so the admin below adds the second one.
  await pool.query(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls)
     VALUES ($1, 'PBX-1', 'pbx-1.example', 5038, false)`,
    [tenant],
  );
  admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'system_admin' });
  operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'cti_operator' });
}

beforeAll(async () => {
  const [started, testPbx] = await Promise.all([startMigratedDatabase(8), startTestPbx()]);
  pool = started.pool;
  pbx = testPbx;
  const issuer = await createTestIssuer();
  await seed(issuer);
  runtime = startCtiRuntime({ pool, kek, pollMs: 200, testPollMs: 100, onError: () => undefined });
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
    modules: [ctiRoutes({ pool, audit, connections: { kek, testTimeoutMs: 20_000 } })],
  });
  close = async () => {
    await app.close();
    await runtime.stop();
    await pool.end();
    await Promise.all([started.database.container.stop(), pbx.stop()]);
  };
}, 900_000);

afterAll(async () => {
  await close?.();
});

const call = (
  who: TestPerson,
  input: { method: 'GET' | 'POST' | 'PUT'; path: string; payload?: object },
) =>
  app.inject({
    method: input.method,
    url: `/api/v1/cti/connections${input.path}`,
    headers: who.headers,
    ...(input.payload ? { payload: input.payload } : {}),
  });

const pbxConfig = () => ({
  host: pbx.host,
  port: pbx.port,
  tls: false,
  inbound_contexts: ['from-trunk'],
});

const dbStatus = async () =>
  (
    await pool.query<{ status: string; port: number; config_version: number }>(
      'SELECT status, port, config_version FROM call.pbx_connection WHERE id = $1',
      [connectionId],
    )
  ).rows[0];

describe('PBX admin panel API', () => {
  it('admin adds a second PBX; the gateway test passes and the connection turns connected', async () => {
    const created = await call(admin, {
      method: 'POST',
      path: '',
      payload: {
        name: 'PBX-2',
        ...pbxConfig(),
        events_account: pbx.events,
        control_account: pbx.control,
      },
    });
    expect(created.statusCode).toBe(201);
    connectionId = created.json<{ id: string }>().id;
    expect(created.json()).toMatchObject({ status: 'disabled', version: 0, pending_version: 1 });

    const tested = await call(admin, { method: 'POST', path: `/${connectionId}/test` });
    expect(tested.statusCode).toBe(200);
    expect(tested.json()).toMatchObject({
      ok: true,
      state: 'active',
      mode: 'gateway',
      version: 1,
      checks: [
        { name: 'events_login', ok: true },
        { name: 'control_login', ok: true },
      ],
      connection: { version: 1, pending_version: null, has_control_account: true },
    });

    const enabled = await call(admin, { method: 'POST', path: `/${connectionId}/enable` });
    expect(enabled.json()).toMatchObject({ status: 'disconnected' });
    await vi.waitFor(async () => expect((await dbStatus())?.status).toBe('connected'), {
      timeout: 20_000,
    });
    const list = await call(admin, { method: 'GET', path: '' });
    expect(list.json<{ name: string }[]>().map((item) => item.name)).toEqual(['PBX-1', 'PBX-2']);
  }, 60_000);

  it('a failing test of a new version keeps the previous configuration running', async () => {
    const updated = await call(admin, {
      method: 'PUT',
      path: `/${connectionId}`,
      payload: {
        ...pbxConfig(),
        events_account: { username: 'lavin-events', secret: 'wrong-secret' },
      },
    });
    expect(updated.json()).toMatchObject({ version: 1, pending_version: 2 });

    const tested = await call(admin, { method: 'POST', path: `/${connectionId}/test` });
    expect(tested.json()).toMatchObject({
      ok: false,
      state: 'failed',
      version: 2,
      connection: { version: 1, pending_version: null, status: 'connected' },
    });
    expect(runtime.running()).toContain(connectionId);
    expect(await dbStatus()).toMatchObject({ status: 'connected', config_version: 1 });
    const { rows } = await pool.query<{ version: number; state: string }>(
      `SELECT version, state FROM call.pbx_connection_version WHERE connection_id = $1
        ORDER BY version`,
      [connectionId],
    );
    expect(rows).toEqual([
      { version: 1, state: 'active' },
      { version: 2, state: 'failed' },
    ]);
  }, 60_000);

  it('tests from the API itself when the tenant chose mode api', async () => {
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ($1, $2, 'prod', '"api"', 1, 'active', $3)`,
      [CONNECTION_TEST_MODE_KEY, tenant, admin.id],
    );
    await call(admin, { method: 'PUT', path: `/${connectionId}`, payload: pbxConfig() });
    await runtime.stop(); // no gateway left to answer: the API must test by itself
    const tested = await call(admin, { method: 'POST', path: `/${connectionId}/test` });
    expect(tested.json()).toMatchObject({ ok: true, state: 'active', mode: 'api', version: 3 });
  }, 60_000);

  it('maps extensions and reads them back', async () => {
    const extensions = [{ extension: '101', user_id: operator.id }];
    const path = `/${connectionId}/extensions`;
    expect((await call(admin, { method: 'PUT', path, payload: { extensions } })).statusCode).toBe(
      200,
    );
    expect((await call(admin, { method: 'GET', path })).json()).toEqual({ extensions });
  });

  it('a non-admin is refused on every route', async () => {
    const routes = [
      { method: 'GET', path: '' },
      { method: 'POST', path: '', payload: { name: 'X', ...pbxConfig() } },
      { method: 'PUT', path: `/${connectionId}`, payload: pbxConfig() },
      { method: 'POST', path: `/${connectionId}/test` },
      { method: 'POST', path: `/${connectionId}/disable` },
      { method: 'GET', path: `/${connectionId}/extensions` },
    ] as const;
    for (const route of routes) expect((await call(operator, route)).statusCode).toBe(403);
    expect((await dbStatus())?.status).not.toBe('disabled');
  });

  it('disabling stops the connection; AMI accounts never leave the secret store', async () => {
    const disabled = await call(admin, { method: 'POST', path: `/${connectionId}/disable` });
    expect(disabled.json()).toMatchObject({ status: 'disabled' });
    const { rows } = await pool.query<{ text: string }>(
      `SELECT payload::text AS text FROM evnt.outbox WHERE event_type = 'cti.connection.changed.v1'
       UNION ALL SELECT changes::text FROM logs.audit_event WHERE entity_type = 'cti.connection'`,
    );
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row.text).not.toContain(pbx.events.secret);
      expect(row.text).not.toContain('wrong-secret');
      expect(row.text).not.toContain('lavin-events');
    }
  });
});
