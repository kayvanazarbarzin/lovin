// T-551 test harness: a migrated database with the real permission matrix, the channel and PBX admin
// routes, a stub plugin and these plugins: acme.sms (channel text+webhook) and acme.pbx (PBX
// originate+hangup+queue_status), both enabled; acme.off (both adapters) installed but off for the
// tenant; acme.crm (no adapter) enabled; acme.dark (both adapters) enabled but unreachable. People:
// a tenant admin, a viewer, an admin bound to unit B only, and an admin of another tenant.
import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { loadAccess } from '@lavin/authz';
import { kekFromBytes } from '@lavin/settings';
import { createPerson, createTestIssuer, type TestPerson } from '@lavin/test-kit';
import type { InjectOptions } from 'fastify';
import { buildApp } from '../app.ts';
import { createTokenVerifier } from '../auth.ts';
import { createAuditStore } from '../modules/audit/index.ts';
import { channelRoutes } from '../modules/channels/index.ts';
import { ctiRoutes } from '../modules/cti/index.ts';
import { startMigratedDatabase } from './database.ts';
import {
  installPlugin,
  startStubAdapter,
  switchPlugin,
  type StubAdapter,
  type TestPlugin,
} from './plugin-adapter.ts';

const PLUGINS: TestPlugin[] = [
  { id: 'acme.sms', adapters: { channel: { capabilities: ['text', 'webhook'] } } },
  {
    id: 'acme.pbx',
    adapters: { pbx: { capabilities: ['originate', 'hangup', 'queue_status'] } },
  },
  {
    id: 'acme.off',
    adapters: { channel: { capabilities: ['text'] }, pbx: { capabilities: ['originate'] } },
  },
  { id: 'acme.crm', adapters: {} },
  {
    id: 'acme.dark',
    adapters: { channel: { capabilities: ['text'] }, pbx: { capabilities: ['originate'] } },
  },
];

/** A fresh secret of the contract's form (printable, ≥ 32 characters). */
export const newSecret = () => randomBytes(24).toString('base64url');

async function seed(pool: Awaited<ReturnType<typeof startMigratedDatabase>>['pool']) {
  const ids = {
    tenant: randomUUID(),
    other: randomUUID(),
    unitA: randomUUID(),
    unitB: randomUUID(),
  };
  await pool.query(
    "INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'pa', 'یک'), ($2, 'pb', 'دو')",
    [ids.tenant, ids.other],
  );
  await pool.query(
    `INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'الف'), ($1, $3, 'ب')`,
    [ids.tenant, ids.unitA, ids.unitB],
  );
  for (const plugin of PLUGINS) await installPlugin(pool, plugin);
  for (const pluginId of ['acme.sms', 'acme.pbx', 'acme.crm', 'acme.dark'])
    await switchPlugin(pool, { tenantId: ids.tenant, pluginId, enabled: true });
  await switchPlugin(pool, { tenantId: ids.tenant, pluginId: 'acme.off', enabled: false });
  await switchPlugin(pool, { tenantId: ids.other, pluginId: 'acme.pbx', enabled: true });
  return ids;
}

type Pool = Awaited<ReturnType<typeof startMigratedDatabase>>['pool'];
type Issuer = Awaited<ReturnType<typeof createTestIssuer>>;

async function seedPeople(pool: Pool, issuer: Issuer, ids: Awaited<ReturnType<typeof seed>>) {
  const person = (role: string, extra: object = {}) =>
    createPerson(pool, issuer, { tenantId: ids.tenant, role, ...extra });
  return {
    admin: await person('system_admin'),
    viewer: await person('viewer'),
    unitAdmin: await person('system_admin', { scope: { type: 'business_unit', id: ids.unitB } }),
    stranger: await createPerson(pool, issuer, { tenantId: ids.other, role: 'system_admin' }),
  };
}

/** The API with the channel and PBX admin routes; its log lines go to `logs`. */
async function startApp(
  input: { pool: Pool; issuer: Issuer; kek: ReturnType<typeof kekFromBytes> },
  pluginAdapterUrl: (id: string) => string,
  logs: string[],
) {
  const { pool, issuer, kek } = input;
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
  const audit = createAuditStore(pool);
  return buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    logger: { level: 'debug', stream },
    modules: [
      channelRoutes({ pool, audit, kek, pluginAdapterUrl }),
      ctiRoutes({ pool, audit, connections: { kek, pluginAdapterUrl } }),
    ],
  });
}

export async function startPluginAdmin() {
  const { database, pool } = await startMigratedDatabase(8);
  const ids = await seed(pool);
  const issuer = await createTestIssuer();
  const people = await seedPeople(pool, issuer, ids);
  const stub: StubAdapter = { secrets: new Set(), offered: { channel: [], pbx: [] }, sends: [] };
  const started = await startStubAdapter(stub);
  const pluginAdapterUrl = (id: string) =>
    id === 'acme.dark' ? 'http://127.0.0.1:1' : started.url;
  const kek = kekFromBytes(randomBytes(32));
  const logs: string[] = [];
  const app = await startApp({ pool, issuer, kek }, pluginAdapterUrl, logs);
  const bodies: string[] = [];
  const call = async (who: TestPerson, options: InjectOptions) => {
    const url = `/api/v1${String(options.url)}`;
    const response = await app.inject({ ...options, url, headers: who.headers });
    bodies.push(response.body);
    return response;
  };
  const close = async () => {
    await app.close();
    started.server.close();
    await pool.end();
    await database.container.stop();
  };
  return { pool, kek, ids, people, stub, pluginAdapterUrl, logs, bodies, call, close };
}

export type PluginAdmin = Awaited<ReturnType<typeof startPluginAdmin>>;

/** Every text a secret could leak into: responses, log lines, audit rows and outbox events. */
export async function leakTexts(harness: PluginAdmin) {
  const audit = await harness.pool.query<{ row: string }>(
    'SELECT row_to_json(a)::text AS row FROM logs.audit_event a',
  );
  const outbox = await harness.pool.query<{ row: string }>(
    'SELECT row_to_json(o)::text AS row FROM evnt.outbox o',
  );
  return [
    ...harness.bodies,
    ...harness.logs,
    ...audit.rows.map((item) => item.row),
    ...outbox.rows.map((item) => item.row),
  ].join('\n');
}
