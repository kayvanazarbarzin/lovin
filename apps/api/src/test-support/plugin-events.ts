// T-546 test harness: a migrated database with the real permission matrix, one tenant with two
// teams, plugins enabled for team `own` (or installed but off), and a local HTTP server standing in
// for every plugin's proxy (`/p/<plugin id>/events/v1`; ids in `failing` answer 500).
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { createEvent, handleOnce, type EventEnvelope } from '@lavin/events';
import { kekFromBytes } from '@lavin/settings';
import { MIGRATIONS_DIR, startLavinDatabase, withClient } from '@lavin/test-kit';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';
import { setServiceGrant } from '../modules/iam/index.ts';
import {
  contextKeys,
  deliverPluginEvent,
  PLUGIN_EVENTS_CONSUMER,
  pluginClientId,
  pluginEventIntake,
  type PluginEventDeliveryDeps,
} from '../modules/plugins/index.ts';
import { openCase } from '../modules/support/index.ts';

export interface PluginSpec {
  events: string[];
  permissions: string[];
  on: boolean;
}

export interface Received {
  plugin: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Base {
  database: Awaited<ReturnType<typeof startLavinDatabase>>;
  pool: pg.Pool;
  tenant: string;
  teams: { own: string; other: string };
  received: Received[];
  keys: ReturnType<typeof contextKeys>;
  deps: PluginEventDeliveryDeps;
}

function pluginServer(failing: readonly string[], received: Received[]) {
  return createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      const plugin = String(request.url?.split('/')[2]);
      received.push({ plugin, headers: request.headers, body });
      response.writeHead(failing.includes(plugin) ? 500 : 204).end();
    });
  });
}

async function seedTenant(pool: pg.Pool) {
  const one = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const tenant = randomUUID();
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
  return { tenant, teams: { own: await team('تیم ۱'), other: await team('تیم ۲') } };
}

export async function startEventHarness(failing: readonly string[] = []) {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  const pool = new pg.Pool(database.app);
  const { tenant, teams } = await seedTenant(pool);
  const received: Received[] = [];
  const server = pluginServer(failing, received);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const keys = contextKeys(pool, kekFromBytes(Buffer.alloc(32, 7)));
  const deps: PluginEventDeliveryDeps = {
    pool,
    eventKey: keys.eventKey,
    baseUrl: (id) => `http://127.0.0.1:${port}/p/${id}`,
  };
  const base: Base = { database, pool, tenant, teams, received, keys, deps };
  return {
    ...base,
    install: (id: string, spec: PluginSpec) => install(base, id, spec),
    async stop() {
      await new Promise<void>((done) => server.close(() => done()));
      await pool.end();
      await database.container.stop();
    },
  };
}

export type EventHarness = Awaited<ReturnType<typeof startEventHarness>>;

/** Installs a plugin and, when `on`, enables it for team `own` with its own role binding. */
async function install(harness: Base, id: string, spec: PluginSpec): Promise<void> {
  const { pool, tenant, teams } = harness;
  const key = `sha256:${'c'.repeat(64)}`;
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest, client_jwk)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}')`,
    [id, key, JSON.stringify({ name: id, events: spec.events, permissions: spec.permissions })],
  );
  const clientId = pluginClientId(id, tenant);
  const grant = {
    tenantId: tenant,
    clientId,
    name: `plugin.${id}`,
    displayName: id,
    permissions: spec.permissions,
    scope_type: 'team' as const,
    scope_id: teams.own,
    grantedBy: randomUUID(),
  };
  const roleId = spec.on
    ? await withClient(harness.database.app, (tx) => setServiceGrant(tx, grant))
    : null;
  await pool.query(
    `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
       scope_type, scope_id, client_id, role_id, requested_by, approved_by, changed_by)
     VALUES ($1, $2, $3, '1.0.0', $4, 'team', $5, $6, $7, $8, $9, $9)`,
    [
      tenant,
      id,
      spec.on,
      spec.permissions,
      teams.own,
      clientId,
      roleId,
      randomUUID(),
      randomUUID(),
    ],
  );
}

/** Runs the intake consumer on an event, inbox-deduplicated as the worker runs it. */
export const intake = (harness: Pick<Base, 'pool'>, event: EventEnvelope) =>
  handleOnce(
    { pool: harness.pool, consumer: PLUGIN_EVENTS_CONSUMER, handler: pluginEventIntake() },
    event,
  );

/** Runs the delivery job until nothing is due. */
export async function drain(harness: Pick<Base, 'deps'>) {
  while (await deliverPluginEvent(harness.deps));
}

/** Opens a case with support's own code; returns its `case.created.v1` as the bus carries it. */
export async function openedCase(harness: Base, teamId: string | null) {
  const correlationId = randomUUID();
  await withClient(harness.database.app, (tx) =>
    openCase(tx, {
      tenantId: harness.tenant,
      title: 'پرونده',
      source: 'phone',
      teamId,
      assigneeId: null,
      severity: 'high',
      actor: { type: 'system', id: 'test' },
      correlationId,
    }),
  );
  const { rows } = await harness.pool.query<EventEnvelope>(
    `SELECT id AS event_id, event_type, schema_version, tenant_id, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
       FROM evnt.outbox WHERE event_type = 'case.created.v1' AND correlation_id = $1`,
    [correlationId],
  );
  const row = rows[0] as EventEnvelope;
  return { ...row, occurred_at: new Date(row.occurred_at).toISOString() };
}

/** A CRM event as its producer writes it (no Corteza needed: scope comes from the payload). */
export function crmEvent(
  harness: Pick<Base, 'tenant'>,
  event: { type: string; aggregate: string; payload: Record<string, unknown> },
): EventEnvelope {
  return createEvent({
    tenant_id: harness.tenant,
    event_type: event.type,
    schema_version: 1,
    aggregate_type: event.aggregate,
    aggregate_id: randomUUID(),
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'system', id: 'test' },
    payload: event.payload,
  });
}

export async function deliveries(harness: Pick<Base, 'pool'>, eventId: string) {
  const { rows } = await harness.pool.query<{
    plugin_id: string;
    status: string;
    attempts: number;
    last_status: number | null;
  }>(
    `SELECT plugin_id, status, attempts, last_status FROM evnt.plugin_delivery
      WHERE event_id = $1 ORDER BY plugin_id`,
    [eventId],
  );
  return rows;
}
