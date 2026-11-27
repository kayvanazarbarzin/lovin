// Starts the worker: connections, jobs and `/health`. `stop` is the graceful shutdown: the health
// server closes, every job finishes its current batch, NATS drains, pools close.
import { cortezaClient, cortezaCrm } from '@lavin/crm-adapter';
import { connectEventBus } from '@lavin/events';
import { loadKek, readSecret } from '@lavin/settings';
import { flowableClient } from '@lavin/workflow-facade';
import pg from 'pg';
import { CORTEZA_TOKEN_SECRET, type WorkerConfig } from './config.ts';
import { createHealth, serveHealth } from './health.ts';
import { startJobs } from './jobs.ts';

const TOKEN_TTL_MS = 60_000;

export type Log = (job: string, error: unknown) => void;

const defaultLog: Log = (job, error) =>
  console.error(`[worker] ${job} failed:`, error instanceof Error ? error.message : String(error));

/** Reads the token from conf.secret_ref at most once a minute, so a rotation is picked up. */
function secretToken(read: () => Promise<string | null>) {
  let cached: { value: string; at: number } | undefined;
  return async () => {
    if (cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.value;
    const value = await read();
    if (!value) throw new Error(`secret ${CORTEZA_TOKEN_SECRET} is not set`);
    cached = { value, at: Date.now() };
    return value;
  };
}

async function crmConnector(config: WorkerConfig, lavin: pg.Pool) {
  if (!config.corteza) return null;
  const kek = await loadKek(config.corteza.kekFile);
  const address = { tenantId: config.tenantId, name: CORTEZA_TOKEN_SECRET };
  const client = cortezaClient({
    baseUrl: config.corteza.baseUrl,
    token: secretToken(() => readSecret(lavin, kek, address)),
  });
  return { client, repository: cortezaCrm(client, { namespace: config.corteza.namespace }) };
}

function pool(connection: pg.PoolConfig, max: number, log: Log) {
  const created = new pg.Pool({ ...connection, max, connectionTimeoutMillis: 2_000 });
  created.on('error', (error) => log('database', error)); // idle client lost; the pool reconnects
  return created;
}

export async function startWorker(config: WorkerConfig, log: Log = defaultLog) {
  const lavin = pool(config.database, 10, log);
  const engine = config.engineDatabase ? pool(config.engineDatabase, 2, log) : null;
  const bus = await connectEventBus({
    ...config.nats,
    name: 'lavin-worker',
    maxReconnectAttempts: -1,
  });
  const health = createHealth(log);
  const resources = {
    tenantId: config.tenantId,
    lavin,
    engine,
    bus,
    flowable: config.flowable ? flowableClient(config.flowable) : null,
    crm: await crmConnector(config, lavin),
    pollMs: config.pollMs,
  };
  const jobs = await startJobs(resources, health);
  const served = await serveHealth(
    () => health.snapshot({ nats: !bus.connection.isClosed() }),
    config.health,
  );
  return {
    healthUrl: served.url,
    async stop() {
      served.server.close();
      await Promise.all(jobs.map((job) => job.stop()));
      await bus.connection.drain();
      await Promise.all([lavin.end(), engine?.end()]);
    },
  };
}

export type Worker = Awaited<ReturnType<typeof startWorker>>;
