// Starts the worker: connections, jobs and `/health`. `stop` is the graceful shutdown: the health
// server closes, every job finishes its current batch, NATS drains, pools close.
import {
  advisoryLock,
  clientCredentialsToken,
  cortezaClient,
  cortezaCrm,
  CORTEZA_CLIENT_SECRET,
} from '@lavin/crm-adapter';
import {
  adminDirectory,
  campaignStageHandlers,
  releaseStepHandlers,
  gatewayEmbedder,
  liveGateway,
  serviceToken,
  slaDueHandler,
  startQualityMetrics,
} from '@lavin/api';
import { channelThrottle } from '@lavin/channel-gateway';
import { connectEventBus, type EventBus } from '@lavin/events';
import { liveFileServices, type FileServices } from '@lavin/files';
import { loadKek, readFileEndpoints, readSecret } from '@lavin/settings';
import { externalWorkerClient, flowableClient } from '@lavin/workflow-facade';
import { Redis } from 'ioredis';
import { hostname } from 'node:os';
import pg from 'pg';
import type { WorkerConfig } from './config.ts';
import { createHealth, serveHealth } from './health.ts';
import { coreApi } from './core-api.ts';
import type { ExternalWorker } from './external-jobs.ts';
import { leadHandlers } from './handlers.ts';
import { startJobs } from './jobs.ts';
import { meetingRecordingJobs } from './meeting-recordings.ts';
import { pluginEventDeps } from './plugin-events.ts';
import { alertsHandler } from './alert-mail.ts';
import { startOpsMetrics } from './ops-metrics.ts';
import { renderCoverOverlay } from './content-cover.ts';
import { renderSubtitleCue } from './content-subtitle.ts';

export type Log = (job: string, error: unknown) => void;

const defaultLog: Log = (job, error) =>
  console.error(`[worker] ${job} failed:`, error instanceof Error ? error.message : String(error));

type Files = FileServices | null;

/** Jobs that use the AI gateway: knowledge ingestion (T-304) and the first responder (T-309). */
function aiJobs(config: WorkerConfig, lavin: pg.Pool, files: Files) {
  return {
    knowledgeIngestion: knowledgeIngestion(config, lavin, files),
    aiResponder: aiResponder(config, lavin),
  };
}

/** The AI gateway as WORKER_CLIENT_ID; the active `ai.gateway_url` wins on every call (T-350). */
function aiGateway(knowledge: NonNullable<WorkerConfig['knowledge']>, lavin: pg.Pool) {
  return liveGateway(lavin, { url: knowledge.gatewayUrl, token: serviceToken(knowledge) });
}

/** Call transcription (T-522): object storage, the KEK (recordings are sealed) and the gateway. */
async function callTranscriber(config: WorkerConfig, lavin: pg.Pool, files: Files) {
  if (!config.knowledge || !files || !config.kekFile) return null;
  const kek = await loadKek(config.kekFile);
  return { pool: lavin, store: files.store, kek, gateway: aiGateway(config.knowledge, lavin) };
}

/** AI first responder (T-309): needs the AI gateway only. */
function aiResponder(config: WorkerConfig, lavin: pg.Pool) {
  const knowledge = config.knowledge;
  if (!knowledge) return null;
  const gateway = aiGateway(knowledge, lavin);
  return { pool: lavin, gateway, embed: gatewayEmbedder(gateway) };
}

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

/** Lead service tasks call the Core API (T-118); off without the service client config. */
function coreApiHandlers(config: WorkerConfig) {
  const tasks = config.serviceTasks;
  if (!tasks) return {};
  const token = serviceToken({
    tokenUrl: tasks.tokenUrl,
    clientId: tasks.clientId,
    secret: tasks.secret,
  });
  return leadHandlers(coreApi({ baseUrl: tasks.coreApiUrl, token }));
}

/** Valkey connection of the send throttle (T-212); fails fast so a Valkey outage retries sends. */
function valkeyClient(config: WorkerConfig, log: Log) {
  const settings = config.channels?.valkey;
  if (!settings) return null;
  const client = new Redis({ ...settings, enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  client.on('error', (error) => log('valkey', error)); // ioredis reconnects by itself
  return client;
}

/** Email and Bot API senders read their account secrets with the KEK (T-122). */
async function channelSenders(
  config: WorkerConfig,
  lavin: pg.Pool,
  valkey: Redis | null,
  files: Files,
) {
  if (!config.channels) return null;
  const { kekFile, publicUrl, baseUrls, imapPollMs, internalHosts } = config.channels;
  const kek = await loadKek(kekFile);
  const store = files?.store ?? null;
  const throttle = valkey ? { throttle: channelThrottle({ valkey }) } : {};
  return {
    email: { pool: lavin, kek, publicUrl, ...throttle },
    bot: { pool: lavin, kek, baseUrls, internalHosts, ...throttle, ...(store ? { store } : {}) },
    media: store ? { pool: lavin, kek, baseUrls, store, clamd: files?.clamd ?? null } : null,
    imapPollMs,
  };
}

/** BPM service tasks: Flowable external worker. `sla.due` (T-121), the campaign start/finish
 * (T-325) and the AI change release steps (T-407) always run with Flowable; the release waits for
 * its eval run by leaving the job locked, so that topic is looked at every minute. */
function externalWorker(config: WorkerConfig, lavin: pg.Pool): ExternalWorker | null {
  if (!config.flowable) return null;
  return {
    client: externalWorkerClient(config.flowable),
    workerId: `lavin-worker-${hostname()}-${process.pid}`,
    handlers: {
      ...coreApiHandlers(config),
      'sla.due': slaDueHandler({ db: lavin, tenantId: config.tenantId }),
      ...campaignStageHandlers({ db: lavin, tenantId: config.tenantId }),
      ...releaseStepHandlers({ db: lavin, tenantId: config.tenantId }),
    },
    pollMs: config.pollMs,
    lockDurations: { 'ai.release.evaluate': 'PT1M' },
  };
}

/** Jobs that run only when their engine or connector is configured. */
async function optionalJobs(
  config: WorkerConfig,
  lavin: pg.Pool,
  valkey: Redis | null,
  files: Files,
) {
  return {
    crm: await crmConnector(config, lavin),
    external: externalWorker(config, lavin),
    channels: await channelSenders(config, lavin, valkey, files),
    ...fileJobs(config, lavin, files),
    ...aiJobs(config, lavin, files),
    callTranscription: await callTranscriber(config, lavin, files),
    meetingRecordings: await meetingRecordingJobs(config, lavin, files),
    pluginEvents: await pluginEventDeps(config, lavin),
    directorySync: config.keycloakAdmin
      ? { pool: lavin, directory: adminDirectory(config.keycloakAdmin), tenantId: config.tenantId }
      : null,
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
  const valkey = valkeyClient(config, log);
  const files = await workerFiles(config, lavin);
  const resources = {
    tenantId: config.tenantId,
    webUrl: config.webUrl,
    lavin,
    engine,
    bus,
    flowable: config.flowable ? flowableClient(config.flowable) : null,
    ...(await optionalJobs(config, lavin, valkey, files)),
    pollMs: config.pollMs,
  };
  const jobs = await startJobs(resources, health);
  const ops = await startOps(config, { lavin, bus, valkey, health }, log);
  return {
    healthUrl: ops.url,
    async stop() {
      ops.stop();
      await Promise.all(jobs.map((job) => job.stop()));
      await bus.connection.drain();
      valkey?.disconnect();
      await Promise.all([lavin.end(), engine?.end()]);
    },
  };
}

export type Worker = Awaited<ReturnType<typeof startWorker>>;

interface OpsInput {
  lavin: pg.Pool;
  bus: EventBus;
  valkey: Redis | null;
  health: ReturnType<typeof createHealth>;
}

/** The health port, with Alertmanager's webhook, and the metrics the alert rules read (T-412, T-525). */
async function startOps(config: WorkerConfig, input: OpsInput, log: Log) {
  const { lavin, bus, valkey, health } = input;
  const metrics = startOpsMetrics({
    pool: lavin,
    tenantId: config.tenantId,
    bus,
    valkey,
    aiGatewayUrl: config.aiGatewayUrl,
  });
  const quality = startQualityMetrics({ pool: lavin, tenantId: config.tenantId });
  const served = await serveHealth(
    () => ({ ...health.snapshot({ nats: !bus.connection.isClosed() }), version: config.version }),
    config.health,
    await alertRoutes(config, lavin, log),
  );
  return {
    url: served.url,
    stop() {
      metrics.stop();
      quality.stop();
      served.server.close();
    },
  };
}

/** Alertmanager's webhook (T-412), only when its token and the KEK are configured. */
async function alertRoutes(config: WorkerConfig, lavin: pg.Pool, log: Log) {
  if (!config.alerts) return {};
  const kek = await loadKek(config.alerts.kekFile);
  const deps = { pool: lavin, kek, tenantId: config.tenantId, token: config.alerts.token, log };
  return { '/alerts': alertsHandler(deps) };
}

/** Object storage and clamd: the admin's `files.*` settings, else `.env` (T-349). */
async function workerFiles(config: WorkerConfig, lavin: pg.Pool) {
  const kekFile = config.kekFile;
  if (!kekFile) return liveFileServices({ boot: config.files });
  const kek = await loadKek(kekFile);
  const read = () => readFileEndpoints(lavin, kek, config.tenantId);
  return liveFileServices({ boot: config.files, read });
}

/** What media jobs draw (cover text, subtitle bands) and speech to text (T-518) through the gateway. */
function mediaRenderers(config: WorkerConfig, lavin: pg.Pool) {
  const gateway = config.knowledge ? aiGateway(config.knowledge, lavin) : undefined;
  return { coverOverlay: renderCoverOverlay, subtitleCue: renderSubtitleCue, gateway };
}

/** Jobs on stored files: antivirus scan, recording retention, template renders, exports, media. */
function fileJobs(config: WorkerConfig, lavin: pg.Pool, files: Files) {
  if (!files) {
    return {
      attachmentScan: null,
      recordingRetention: null,
      contentRender: null,
      reportExport: null,
      mediaJobs: null,
    };
  }
  const { store, clamd } = files;
  return {
    attachmentScan: clamd ? { pool: lavin, store, clamd } : null,
    recordingRetention: { pool: lavin, store },
    contentRender: { pool: lavin, tenantId: config.tenantId, store },
    reportExport: { pool: lavin, tenantId: config.tenantId, store },
    mediaJobs: config.media
      ? { pool: lavin, store, ...config.media, ...mediaRenderers(config, lavin) }
      : null,
  };
}

/** Knowledge ingestion (T-304): needs object storage and the AI gateway. */
function knowledgeIngestion(config: WorkerConfig, lavin: pg.Pool, files: Files) {
  const knowledge = config.knowledge;
  if (!knowledge || !files) return null;
  return {
    pool: lavin,
    tenantId: config.tenantId,
    store: files.store,
    embed: gatewayEmbedder(aiGateway(knowledge, lavin)),
  };
}
