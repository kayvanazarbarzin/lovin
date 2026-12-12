// CTI runtime (ADR-005 §CTI 1): one worker per active `call.pbx_connection` row. The rows are
// re-read every `pollMs`; a new or re-enabled row starts its worker, `disabled` or a deleted row
// stops it, and a changed endpoint or rotated credential restarts it — no process restart needed.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { asteriskAmiDriver } from './asterisk-ami-driver.ts';
import { amiEndpoint } from './connection-test.ts';
import { dialPending } from './dialer.ts';
import { monitorPending } from './monitor.ts';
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
}

export interface CtiRuntimeOptions {
  pool: Pool;
  kek: Kek;
  pollMs?: number;
  /** How often click-to-call (T-216) and monitor (T-521) requests are picked up; default 500 ms. */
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
}

const ACTIVE = `
  SELECT c.id, c.tenant_id, c.driver, c.host, c.port, c.tls, c.reconnect_policy, c.inbound_contexts,
         e.name AS events_secret, e.rotated_at AS events_rotated,
         k.name AS control_secret, k.rotated_at AS control_rotated
    FROM call.pbx_connection c
    LEFT JOIN conf.secret_ref e ON e.id = c.events_cred_ref AND e.revoked_at IS NULL
    LEFT JOIN conf.secret_ref k ON k.id = c.control_cred_ref AND k.revoked_at IS NULL
   WHERE c.status <> 'disabled'`;

function endpoint(options: CtiRuntimeOptions, row: ConnectionRow, name: string | null) {
  return name ? amiEndpoint(options, row, name) : Promise.resolve(undefined);
}

async function openWorker(options: CtiRuntimeOptions, row: ConnectionRow): Promise<PbxDriver> {
  if (row.driver !== 'asterisk_ami') throw new Error(`driver ${row.driver} is not available`);
  const events = await endpoint(options, row, row.events_secret);
  if (!events) throw new Error('connection has no events credential');
  const driver = asteriskAmiDriver({
    events,
    control: await endpoint(options, row, row.control_secret),
    heartbeatMs: options.heartbeatMs,
    backoff: {
      baseMs: row.reconnect_policy.base_ms ?? 1_000,
      capMs: row.reconnect_policy.max_ms ?? 60_000,
    },
    onError: (error) => options.onError(error, row.id),
  });
  const connection = { id: row.id, tenantId: row.tenant_id, inboundContexts: row.inbound_contexts };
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
