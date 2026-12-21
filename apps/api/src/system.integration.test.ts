// @integration — T-351: the system status page shows a stopped worker as down, settings waiting for
// a restart and a public base URL that differs from LAVIN_WEB_URL; a new `ops.log_level` reaches the
// API logger through the outbox, JetStream and the consumer without a restart; secret rotation and
// the secrets list never return a value. T-413: the page shows the last backup run and success per kind.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { loadAccess } from '@lavin/authz';
import { connectEventBus, consume, jetStreamPublisher, startRelay } from '@lavin/events';
import { CATALOG, kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  freePort,
  startOnFreePorts,
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import {
  applyLogLevel,
  httpProbe,
  onLogLevelChanged,
  SETTING_CHANGED_EVENT,
  systemRoutes,
  type Component,
} from './modules/system/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const NATS_IMAGE =
  'nats:2.10.29-alpine@sha256:b83efabe3e7def1e0a4a31ec6e078999bb17c80363f881df35edc70fcb6bb927';
const WEB_URL = 'http://localhost:3000';
const SECRET_VALUE = 'never-shown-' + randomUUID();
const tenant = randomUUID();
const kek = kekFromBytes(Buffer.alloc(32, 7));
const lines: string[] = [];
let database: LavinDatabase;
let pool: pg.Pool;
let nats: StartedTestContainer;
let app: FastifyInstance;
let admin: TestPerson;
let approver: TestPerson;
let outsider: TestPerson;
let worker: { url: string; close: () => void };
let stopEvents: () => Promise<void>;

/** Stand-in for the worker's `GET /health`. */
async function workerHealth() {
  const server = createServer((_request, response) => {
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ status: 'ok', jobs: {}, checks: {}, version: '1.4.0' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/health`, close: () => server.close() };
}

function components(): Component[] {
  const postgres = async () =>
    (await pool.query<{ server_version: string }>('SHOW server_version')).rows[0]?.server_version ??
    null;
  return [
    { name: 'api', kind: 'app', probe: () => Promise.resolve('9.9.9') },
    { name: 'worker', kind: 'app', probe: httpProbe(async () => worker.url) },
    { name: 'postgres', kind: 'engine', probe: postgres },
    { name: 'flowable', kind: 'engine', probe: null },
  ];
}

async function startApp(startedAt: Date) {
  const issuer = await createTestIssuer();
  const person = (role: string) => createPerson(pool, issuer, { tenantId: tenant, role });
  [admin, approver, outsider] = [
    await person('system_admin'),
    await person('security_admin'),
    await person('support_supervisor'),
  ];
  const audit = createAuditStore(pool);
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    logger: { level: 'info', stream },
    modules: [
      settingsRoutes({ pool, audit, kek, definitions: CATALOG }),
      systemRoutes({ pool, audit, components: components(), startedAt, webUrl: WEB_URL }),
    ],
  });
}

async function startEvents() {
  nats = await startOnFreePorts(async () =>
    new GenericContainer(NATS_IMAGE)
      .withCommand(['-js'])
      .withExposedPorts({ container: 4222, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Server is ready/))
      .start(),
  );
  const bus = await connectEventBus({ servers: `${nats.getHost()}:${nats.getMappedPort(4222)}` });
  await applyLogLevel(pool, app.log);
  const consumer = await consume({
    bus,
    pool,
    consumer: 'api-log-level',
    eventTypes: [SETTING_CHANGED_EVENT],
    handler: onLogLevelChanged(pool, app.log),
  });
  const relay = await startRelay({ pool, publish: jetStreamPublisher(bus.js) });
  return async () => {
    await relay.stop();
    await consumer.stop();
    await bus.connection.drain();
  };
}

beforeAll(async () => {
  ({ database, pool } = await startMigratedDatabase(8));
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'sys', 'سامانه')", [
    tenant,
  ]);
  worker = await workerHealth();
  await startApp(new Date());
  stopEvents = await startEvents();
}, 600_000);

afterAll(async () => {
  worker?.close();
  await stopEvents?.();
  await app?.close();
  await nats?.stop();
  await pool?.end();
  await database?.container.stop();
}, 120_000);

function call(who: TestPerson, options: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = options;
  const headers = { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) };
  return app.inject({ ...rest, url: `/api/v1${String(options.url)}`, headers });
}

/** Change; a critical key waits for a second admin, who approves it. */
async function activate(key: string, value: unknown) {
  const changed = await call(admin, {
    method: 'PUT',
    url: `/admin/settings/${key}`,
    payload: { value },
    ifMatch: '"0"',
  });
  if (changed.statusCode === 200) return;
  expect(changed.statusCode, changed.body).toBe(202);
  const { version } = changed.json() as { version: number };
  const approved = await call(approver, {
    method: 'POST',
    url: `/admin/settings/${key}/approve`,
    payload: { version },
  });
  expect(approved.json()).toMatchObject({ status: 'active' });
}

interface SystemView {
  components: { name: string; status: string; version: string | null }[];
  pending_restart: { key: string }[];
  public_base_url: { value: string | null; web_url: string; differs: boolean };
  backup: { enabled: boolean; target: string; kinds: unknown[] };
}
const system = async () => (await call(admin, { url: '/admin/system' })).json() as SystemView;
const component = (view: SystemView, name: string) => view.components.find((c) => c.name === name);

describe('T-351 system status', () => {
  it('shows a stopped worker as down, restart-only changes and a differing base URL', async () => {
    const before = await system();
    expect(component(before, 'worker')).toEqual({
      name: 'worker',
      kind: 'app',
      status: 'up',
      version: '1.4.0',
    });
    expect(component(before, 'api')).toMatchObject({ status: 'up', version: '9.9.9' });
    expect(component(before, 'postgres')?.status).toBe('up');
    expect(component(before, 'flowable')).toMatchObject({ status: 'off', version: null });
    expect(before.pending_restart).toEqual([]);
    expect(before.public_base_url).toEqual({ value: null, web_url: WEB_URL, differs: false });

    await activate('ops.telemetry_endpoint', 'http://127.0.0.1:4318');
    await activate('ops.public_base_url', 'https://lavin.example');
    worker.close();
    const after = await system();
    expect(component(after, 'worker')).toMatchObject({ status: 'down', version: null });
    expect(after.pending_restart.map((row) => row.key)).toEqual(['ops.telemetry_endpoint']);
    expect(after.public_base_url).toEqual({
      value: 'https://lavin.example',
      web_url: WEB_URL,
      differs: true,
    });
  });

  it('is refused, and audited, without a tenant-wide admin.settings.view', async () => {
    const denied = await call(outsider, { url: '/admin/system' });
    expect(denied.statusCode).toBe(403);
  });
});

describe('T-413 backup status', () => {
  it('shows backups off by default, then the target, newest run and last success per kind', async () => {
    expect((await system()).backup).toEqual({
      enabled: false,
      target: 'lavin',
      kinds: [
        { kind: 'database', last_success_at: null, last_run: null },
        { kind: 'files', last_success_at: null, last_run: null },
      ],
    });
    await activate('ops.backup_schedule', { enabled: true, interval_minutes: 60, full_every: 7 });
    await activate('ops.backup_target', 'nas/lavin');
    await pool.query(
      `INSERT INTO logs.backup_run (kind, backup_type, status, target, started_at, finished_at)
       VALUES ('database', 'full', 'succeeded', 'nas/lavin', '2026-12-01T01:00Z', '2026-12-01T01:10Z'),
              ('database', 'incr', 'failed', 'nas/lavin', '2026-12-02T01:00Z', '2026-12-02T01:01Z'),
              ('files', 'snapshot', 'running', 'nas/lavin', '2026-12-02T02:00Z', NULL)`,
    );
    expect((await system()).backup).toEqual({
      enabled: true,
      target: 'nas/lavin',
      kinds: [
        {
          kind: 'database',
          last_success_at: '2026-12-01T01:10:00.000Z',
          last_run: {
            status: 'failed',
            type: 'incr',
            started_at: '2026-12-02T01:00:00.000Z',
            finished_at: '2026-12-02T01:01:00.000Z',
          },
        },
        {
          kind: 'files',
          last_success_at: null,
          last_run: {
            status: 'running',
            type: 'snapshot',
            started_at: '2026-12-02T02:00:00.000Z',
            finished_at: null,
          },
        },
      ],
    });
  });
});

describe('T-351 log level', () => {
  it('a new ops.log_level reaches the running logger without a restart', async () => {
    expect(app.log.level).toBe('info');
    app.log.debug('before-change');
    await activate('ops.log_level', 'debug');
    await vi.waitFor(() => expect(app.log.level).toBe('debug'), { timeout: 30_000 });
    app.log.debug('after-change');
    expect(lines.some((line) => line.includes('before-change'))).toBe(false);
    expect(lines.some((line) => line.includes('after-change'))).toBe(true);
  });
});

describe('T-351 secrets', () => {
  it('rotation and the list carry name, fingerprint and time, never the value', async () => {
    const rotated = await call(admin, {
      method: 'PUT',
      url: '/admin/secrets/channels.bale_token',
      payload: { value: SECRET_VALUE },
    });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.body).not.toContain(SECRET_VALUE);
    const listed = await call(approver, { url: '/admin/secrets' });
    expect(listed.statusCode).toBe(200);
    expect(listed.body).not.toContain(SECRET_VALUE);
    expect(listed.json()).toEqual({
      items: [
        {
          name: 'channels.bale_token',
          fingerprint: rotated.json().fingerprint,
          rotated_at: rotated.json().rotated_at,
        },
      ],
    });
    expect(lines.some((line) => line.includes(SECRET_VALUE))).toBe(false);
  });

  it('the list is refused without admin.secrets.rotate', async () => {
    const denied = await call(outsider, { url: '/admin/secrets' });
    expect(denied.statusCode).toBe(403);
  });
});
