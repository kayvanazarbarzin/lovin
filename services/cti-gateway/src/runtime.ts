// CTI runtime (ADR-005 §CTI 1): one worker per active `call.pbx_connection` row. The rows are
// re-read every `pollMs`; a new or re-enabled row starts its worker, `disabled` or a deleted row
// stops it, and a changed endpoint or rotated credential restarts it — no process restart needed.
// A `plugin` connection (T-548) runs the plugin's adapter as its driver while the plugin is enabled
// for the tenant; enabling, disabling or reinstalling the plugin changes the row and restarts it.
// A `grandstream_ucm` connection (T-530) uses the UCM's own API with the same two accounts; its
// calls from an inbound trunk are inbound whatever the row's contexts say.
import { setTimeout as sleep } from 'node:timers/promises';
import { adapterBaseUrl } from '@lavin/http';
import { readSecret, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { asteriskAmiDriver } from './asterisk-ami-driver.ts';
import { amiEndpoint } from './connection-test.ts';
import { dialPending } from './dialer.ts';
import { handoffPending } from './handoffs.ts';
import { monitorPending } from './monitor.ts';
import { declaredPbxCapabilities, pluginPbxDriver } from './plugin-driver.ts';
import { UCM_INBOUND_CONTEXT } from './ucm-calls.ts';
import { grandstreamUcmDriver } from './ucm-driver.ts';
import { observeQueues, syncQueues } from './queues.ts';
import { collectRecordings, type RecordingCopier } from './recordings.ts';
import type { PbxDriver } from './driver.ts';
import { startConnection } from './gateway.ts';
import { testRequestedVersions } from './version-tests.ts';

interface ConnectionRow {
  id: string;
  tenant_id: string;
  driver: string;
  host: string;
  port: number;
  tls: boolean;
  reconnect_policy: { base_ms?: number; max_ms?: number };
  inbound_contexts: string[];
  events_secret: string | null;
  events_rotated: Date | null;
  control_secret: string | null;
  control_rotated: Date | null;
  plugin_id: string | null;
  plugin_enabled: boolean | null;
  plugin_declared: unknown;
}

export interface CtiRuntimeOptions {
  pool: Pool;
  kek: Kek;
  pollMs?: number;
  /** How often click-to-call (T-216), monitor (T-521) and bot hand-off (T-559) requests are picked
   * up; default 500 ms. */
  dialPollMs?: number;
  /** How often connection tests requested by the API are picked up (T-219); default 500 ms. */
  testPollMs?: number;
  /** How often queue members are synced and queue status observed (T-520); default 5 s. */
  queuePollMs?: number;
  heartbeatMs?: number;
  /** Recording copies (T-218); off without a mounted recording folder and an object store. */
  recordings?: (Omit<RecordingCopier, 'pool' | 'kek'> & { pollMs?: number }) | undefined;
  /** Connection and event-processing failures, never with credential values (PoC finding 3). */
  onError: (error: unknown, connectionId: string | null) => void;
  /** Base URL of a plugin's adapter routes (T-548); default its proxy on `plugin-adapters`. */
  pluginAdapterUrl?: ((pluginId: string) => string) | undefined;
}

const ACTIVE = `
  SELECT c.id, c.tenant_id, c.driver, c.host, c.port, c.tls, c.reconnect_policy, c.inbound_contexts,
         e.name AS events_secret, e.rotated_at AS events_rotated,
         k.name AS control_secret, k.rotated_at AS control_rotated,
         c.plugin_id, pt.enabled AS plugin_enabled,
         p.manifest->'adapters'->'pbx'->'capabilities' AS plugin_declared
    FROM call.pbx_connection c
    LEFT JOIN conf.secret_ref e ON e.id = c.events_cred_ref AND e.revoked_at IS NULL
    LEFT JOIN conf.secret_ref k ON k.id = c.control_cred_ref AND k.revoked_at IS NULL
    LEFT JOIN conf.plugin_tenant pt ON pt.plugin_id = c.plugin_id AND pt.tenant_id = c.tenant_id
    LEFT JOIN conf.plugin p ON p.id = c.plugin_id AND p.manifest->'adapters' ? 'pbx'
   WHERE c.status <> 'disabled'`;

function endpoint(options: CtiRuntimeOptions, row: ConnectionRow, name: string | null) {
  return name ? amiEndpoint(options, row, name) : Promise.resolve(undefined);
}

const backoffOf = (row: ConnectionRow) => ({
  baseMs: row.reconnect_policy.base_ms ?? 1_000,
  capMs: row.reconnect_policy.max_ms ?? 60_000,
});

/** Only while the plugin is enabled for the tenant and its manifest declares a PBX adapter. */
async function pluginDriver(options: CtiRuntimeOptions, row: ConnectionRow): Promise<PbxDriver> {
  if (!row.plugin_id || !row.plugin_enabled || row.plugin_declared === null)
    throw new Error('plugin is not enabled for this tenant or declares no PBX adapter');
  const secret = (name: string | null) =>
    name ? readSecret(options.pool, options.kek, { tenantId: row.tenant_id, name }) : null;
  const eventsSecret = await secret(row.events_secret);
  if (!eventsSecret) throw new Error('connection has no events credential');
  return pluginPbxDriver({
    baseUrl: (options.pluginAdapterUrl ?? adapterBaseUrl)(row.plugin_id),
    connectionId: row.id,
    eventsSecret,
    controlSecret: (await secret(row.control_secret)) ?? undefined,
    declared: declaredPbxCapabilities(row.plugin_declared),
    backoff: backoffOf(row),
    onError: (error) => options.onError(error, row.id),
  });
}

/** AMI and the UCM API both take a `{username, secret}` events and optional control account. */
async function accountDriver(options: CtiRuntimeOptions, row: ConnectionRow): Promise<PbxDriver> {
  const make = { asterisk_ami: asteriskAmiDriver, grandstream_ucm: grandstreamUcmDriver }[
    row.driver
  ];
  if (!make) throw new Error(`driver ${row.driver} is not available`);
  const events = await endpoint(options, row, row.events_secret);
  if (!events) throw new Error('connection has no events credential');
  return make({
    events,
    control: await endpoint(options, row, row.control_secret),
    heartbeatMs: options.heartbeatMs,
    backoff: backoffOf(row),
    onError: (error) => options.onError(error, row.id),
  });
}

async function openWorker(options: CtiRuntimeOptions, row: ConnectionRow): Promise<PbxDriver> {
  const driver =
    row.driver === 'plugin' ? await pluginDriver(options, row) : await accountDriver(options, row);
  const inboundContexts =
    row.driver === 'grandstream_ucm' ? [UCM_INBOUND_CONTEXT] : row.inbound_contexts;
  const connection = { id: row.id, tenantId: row.tenant_id, inboundContexts };
  return startConnection(options.pool, connection, driver);
}

/** Running workers by connection id; a failed start keeps its fingerprint with no driver, so it
 * is retried only when the row (endpoint, credential rotation, …) changes. */
type Workers = Map<string, { fingerprint: string; driver: PbxDriver | null }>;

async function start(options: CtiRuntimeOptions, workers: Workers, row: ConnectionRow) {
  const fingerprint = JSON.stringify(row);
  try {
    workers.set(row.id, { fingerprint, driver: await openWorker(options, row) });
    // A (re)started worker applies its queues' members again (T-520).
    await options.pool.query(
      "UPDATE call.queue SET sync_status = 'pending', error = NULL WHERE connection_id = $1",
      [row.id],
    );
  } catch (error) {
    workers.set(row.id, { fingerprint, driver: null });
    options.onError(error, row.id);
    await options.pool.query(
      "UPDATE call.pbx_connection SET status = 'error' WHERE id = $1 AND status <> 'disabled'",
      [row.id],
    );
  }
}

async function sync(options: CtiRuntimeOptions, workers: Workers) {
  const { rows } = await options.pool.query<ConnectionRow>(ACTIVE);
  const active = new Map(rows.map((row) => [row.id, row]));
  for (const [id, worker] of workers) {
    const row = active.get(id);
    if (row && worker.fingerprint === JSON.stringify(row)) continue;
    workers.delete(id);
    await worker.driver?.stop();
  }
  for (const row of rows) {
    if (!workers.has(row.id)) await start(options, workers, row);
  }
}

/** Runs `work` every `ms` until `signal` aborts (`work` handles its own failures). */
async function repeat(signal: AbortSignal, ms: number, work: () => Promise<void>) {
  while (!signal.aborted) {
    await work();
    await sleep(ms, undefined, { signal }).catch(() => undefined);
  }
}

function runningDrivers(workers: Workers) {
  const drivers = new Map<string, PbxDriver>();
  for (const [id, worker] of workers) if (worker.driver) drivers.set(id, worker.driver);
  return drivers;
}

function recordingLoop(options: CtiRuntimeOptions, signal: AbortSignal) {
  const recordings = options.recordings;
  if (!recordings) return Promise.resolve();
  const copier = { ...recordings, pool: options.pool, kek: options.kek };
  return repeat(signal, recordings.pollMs ?? 10_000, () =>
    collectRecordings(copier).catch((error: unknown) => options.onError(error, null)),
  );
}

export function startCtiRuntime(options: CtiRuntimeOptions) {
  const workers: Workers = new Map();
  const stopping = new AbortController();
  const failed = (error: unknown) => options.onError(error, null);
  const loops = Promise.all([
    repeat(stopping.signal, options.pollMs ?? 5_000, () => sync(options, workers).catch(failed)),
    repeat(stopping.signal, options.dialPollMs ?? 500, async () => {
      const drivers = runningDrivers(workers);
      await dialPending(options.pool, drivers).catch(failed);
      await monitorPending(options.pool, drivers).catch(failed);
      await handoffPending(options.pool, drivers).catch(failed);
    }),
    repeat(stopping.signal, options.testPollMs ?? 500, () =>
      testRequestedVersions(options).then(() => undefined, failed),
    ),
    repeat(stopping.signal, options.queuePollMs ?? 5_000, async () => {
      const drivers = runningDrivers(workers);
      await syncQueues(options.pool, drivers).catch(failed);
      await observeQueues(options.pool, drivers).catch(failed);
    }),
    recordingLoop(options, stopping.signal),
  ]);

  return {
    /** Connection ids with a running worker. */
    running: () => [...workers].filter(([, worker]) => worker.driver).map(([id]) => id),
    driver: (connectionId: string) => workers.get(connectionId)?.driver ?? undefined,
    async stop() {
      stopping.abort();
      await loops;
      await Promise.all([...workers.values()].map((worker) => worker.driver?.stop()));
      workers.clear();
    },
  };
}
