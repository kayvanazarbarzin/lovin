// @integration — T-548 on a migrated database: the CTI runtime runs a `plugin` PBX connection with a
// stub plugin as its driver. Events become calls like AMI events do, call control goes out signed
// with the control secret, and disabling the plugin for the tenant stops the worker.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { verifySignature } from '@lavin/http';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { startCtiRuntime } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const connection = randomUUID();
const PLUGIN = 'acme.pbx-cloud';
const EVENTS_SECRET = randomBytes(24).toString('base64url');
const CONTROL_SECRET = randomBytes(24).toString('base64url');
const AT = new Date().toISOString();
const kek = kekFromBytes(randomBytes(32));
const controls: { path: string; body: string }[] = [];
let pending = [
  {
    kind: 'channel',
    channel: {
      uniqueid: '1700.1',
      linkedid: '1700.1',
      channel: 'PJSIP/trunk-0001',
      caller_number: '09121234567',
      exten: '200',
      context: 'from-trunk',
      up: false,
      at: AT,
    },
  },
];
let database: LavinDatabase;
let pool: pg.Pool;
let stub: Server;
let runtime: ReturnType<typeof startCtiRuntime>;

function answer(path: string, cursor: string | null): unknown {
  if (path.endsWith('/health')) return { up: true };
  if (path.endsWith('/capabilities')) return { pbx: ['originate'] };
  if (path.endsWith('/pbx/channels')) return { cursor: 'c0', channels: [] };
  if (path.endsWith('/pbx/originate')) return {};
  const events = pending;
  pending = [];
  return { cursor: events.length > 0 ? 'c1' : cursor, events };
}

async function startStub() {
  const port = await freePort();
  stub = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const path = request.url ?? '';
      const signed = { method: request.method ?? '', path, body };
      const control = verifySignature(CONTROL_SECRET, request.headers, signed);
      if (!control && !verifySignature(EVENTS_SECRET, request.headers, signed))
        return response.writeHead(401).end();
      if (control) controls.push({ path, body });
      const cursor = new URL(path, 'http://x').searchParams.get('cursor');
      const reply = () =>
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(answer(path, cursor)));
      if (path.includes('/pbx/events') && pending.length === 0) setTimeout(reply, 100);
      else reply();
    });
  });
  await new Promise<void>((resolve) => stub.listen(port, '127.0.0.1', resolve));
  return `http://127.0.0.1:${port}`;
}

async function installPlugin() {
  const digest = `sha256:${'d'.repeat(64)}`;
  const manifest = { id: PLUGIN, adapters: { pbx: { capabilities: ['originate'] } } };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest,
                              client_jwk)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}')`,
    [PLUGIN, digest, JSON.stringify(manifest)],
  );
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, 'x') RETURNING id",
    [tenant, `service.plugin.${PLUGIN}`],
  );
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
       scope_type, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, true, '1.0.0', '{}', 'tenant', $3, $4, $5, $6, $6)`,
    [tenant, PLUGIN, `plugin.${PLUGIN}.${tenant}`, rows[0]?.id, randomUUID(), randomUUID()],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'px', 'PBX')", [tenant]);
  await installPlugin();
  await storeSecret(pool, kek, { tenantId: tenant, name: 'call.plugin_events' }, EVENTS_SECRET);
  await storeSecret(pool, kek, { tenantId: tenant, name: 'call.plugin_control' }, CONTROL_SECRET);
  await pool.query(
    `INSERT INTO call.pbx_connection (id, tenant_id, name, driver, plugin_id, host, port, tls,
       events_cred_ref, control_cred_ref, inbound_contexts, status)
     SELECT $1, $2, 'cloud', 'plugin', $3, 'plugin-acme--pbx-cloud-proxy', 3130, false, e.id, k.id,
            '{from-trunk}', 'disconnected'
       FROM conf.secret_ref e, conf.secret_ref k
      WHERE e.tenant_id = $2 AND e.name = 'call.plugin_events'
        AND k.tenant_id = $2 AND k.name = 'call.plugin_control'`,
    [connection, tenant, PLUGIN],
  );
  const stubUrl = await startStub();
  runtime = startCtiRuntime({
    pool,
    kek,
    pollMs: 200,
    dialPollMs: 100,
    testPollMs: 1_000,
    queuePollMs: 1_000,
    pluginAdapterUrl: () => stubUrl,
    onError: () => undefined,
  });
});

afterAll(async () => {
  await runtime?.stop();
  stub?.closeAllConnections();
  stub?.close();
  await pool?.end();
  await database?.container.stop();
});

const status = async () =>
  (
    await pool.query<{ status: string }>('SELECT status FROM call.pbx_connection WHERE id = $1', [
      connection,
    ])
  ).rows[0]?.status;

describe('plugin PBX connection in the CTI runtime (T-548)', () => {
  it('connects, turns plugin events into calls and sends call control signed', async () => {
    await vi.waitFor(async () => expect(await status()).toBe('connected'), { timeout: 15_000 });
    await vi.waitFor(
      async () => {
        const { rows } = await pool.query<{ direction: string; caller_number: string }>(
          'SELECT direction, caller_number FROM call.call WHERE connection_id = $1',
          [connection],
        );
        // Normalised to E.164 like an AMI caller id.
        expect(rows).toEqual([{ direction: 'inbound', caller_number: '+989121234567' }]);
      },
      { timeout: 10_000 },
    );
    const driver = runtime.driver(connection);
    await driver?.originate({ extension: '101', number: '09121234567', context: 'lavin-dial' });
    expect(controls).toEqual([
      {
        path: `/adapter/v1/${connection}/pbx/originate`,
        body: JSON.stringify({ extension: '101', number: '09121234567', context: 'lavin-dial' }),
      },
    ]);
    await expect(driver?.hangup({ channel: 'PJSIP/trunk-0001' })).rejects.toMatchObject({
      code: 'PBX_CAPABILITY_MISSING',
    });
  });

  it('stops the worker when the plugin is disabled for the tenant', async () => {
    await pool.query(
      `UPDATE conf.plugin_tenant SET enabled = false, role_id = NULL
        WHERE tenant_id = $1 AND plugin_id = $2`,
      [tenant, PLUGIN],
    );
    await vi.waitFor(async () => expect(await status()).toBe('error'), { timeout: 10_000 });
    expect(runtime.running()).toEqual([]);
  });
});
