// Starts the worker: connections, jobs and `/health`. `stop` is the graceful shutdown: the health
// server closes, every job finishes its current batch, NATS drains, pools close.
import {
  advisoryLock,
  clientCredentialsToken,
  cortezaClient,
  cortezaCrm,
  CORTEZA_CLIENT_SECRET,
} from '@lavin/crm-adapter';
import { connectEventBus } from '@lavin/events';
import { loadKek, readSecret } from '@lavin/settings';
import { externalWorkerClient, flowableClient } from '@lavin/workflow-facade';
import { hostname } from 'node:os';
import pg from 'pg';
import type { WorkerConfig } from './config.ts';
import { createHealth, serveHealth } from './health.ts';
import { coreApi } from './core-api.ts';
import type { ExternalWorker } from './external-jobs.ts';
import { leadHandlers } from './handlers.ts';
import { startJobs } from './jobs.ts';
import { serviceToken } from './service-token.ts';

export type Log = (job: string, error: unknown) => void;

const defaultLog: Log = (job, error) =>
  console.error(`[worker] ${job} failed:`, error instanceof Error ? error.message : String(error));

async function crmConnector(config: WorkerConfig, lavin: pg.Pool) {
  if (!config.corteza) return null;
  const { baseUrl, clientId, kekFile, namespace } = config.corteza;
  const kek = await loadKek(kekFile);
  const address = { tenantId: config.tenantId, name: CORTEZA_CLIENT_SECRET };
  const secret = async () => {
    const value = await readSecret(lavin, kek, address);
    if (!value) throw new Error(`secret ${CORTEZA_CLIENT_SECRET} is not set (pnpm crm:setup)`);
    return value;
  };
  const client = cortezaClient({
    baseUrl,
    token: clientCredentialsToken({ baseUrl, clientId, secret }),
  });
  return { client, repository: cortezaCrm(client, { namespace, lock: advisoryLock(lavin) }) };
}

/** BPM service tasks: Flowable external worker whose handlers call the Core API (T-118). */
function externalWorker(config: WorkerConfig): ExternalWorker | null {
  const tasks = config.serviceTasks;
  if (!tasks || !config.flowable) return null;
  const token = serviceToken({
    tokenUrl: tasks.tokenUrl,
    clientId: tasks.clientId,
    secret: tasks.secret,
  });
  return {
    client: externalWorkerClient(config.flowable),
    workerId: `lavin-worker-${hostname()}-${process.pid}`,
    handlers: leadHandlers(coreApi({ baseUrl: tasks.coreApiUrl, token })),
    pollMs: config.pollMs,
  };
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
    external: externalWorker(config),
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
