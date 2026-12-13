// The worker's jobs (ADR-002 §5, ADR-001 §4): engine `lavin_outbox` → evnt.outbox, evnt.outbox →
// NATS, the API modules' consumers (inbox-deduplicated), the Corteza projection and its reconciliation. Every job
// reports to the health registry; stopping a job lets its current batch finish.
import {
  backgroundConsumers,
  customerGroupConsumer,
  documentConsumer,
  ingestPendingDocuments,
  leadScoringConsumer,
  markSlaBreaches,
  purgeExpiredRecordings,
  scanPendingAttachments,
  type AssistDeps,
  type CallTranscriptionDeps,
  type ConsumerDefinition,
  type DirectorySyncDeps,
  type IngestDeps,
  type MediaRunDeps,
  type ExportJobDeps,
  type RenderJobDeps,
  type RetentionDeps,
  type ScanDeps,
} from '@lavin/api';
import {
  botSendHandler,
  emailSendHandler,
  webchatSendHandler,
  SEND_REQUESTED_EVENT,
  type BotSendDeps,
  type EmailSendDeps,
  type MediaDeps,
} from '@lavin/channel-gateway';
import {
  reconcileEntity,
  syncEntity,
  type CortezaClient,
  type CrmEntity,
  type CrmRepository,
  type ProjectionTarget,
} from '@lavin/crm-adapter';
import {
  consume,
  jetStreamPublisher,
  startRelay,
  type EventBus,
  type EventHandler,
  type Running,
} from '@lavin/events';
import { relayEngineEvents, type FlowableClient } from '@lavin/workflow-facade';
import type pg from 'pg';
import { analyticsRefresh } from './analytics-refresh.ts';
import { channelHealth, channelMaintenance } from './channel-jobs.ts';
import { startExternalJobs, type ExternalWorker } from './external-jobs.ts';
import { campaignRun } from './campaign-run.ts';
import { contentMetrics } from './content-metrics.ts';
import { contentPublishing } from './content-publish.ts';
import { contentRenders } from './content-render.ts';
import { directorySync } from './directory-sync.ts';
import { marketingConsumers, marketingLoops } from './marketing-loops.ts';
import { callAnalysis } from './call-analysis.ts';
import { callTranscription } from './call-transcription.ts';
import { mediaJobs } from './media-jobs.ts';
import { forecastSnapshots } from './forecast-snapshot.ts';
import { knowledgeGate } from './knowledge-gate.ts';
import { productionEval } from './production-eval.ts';
import { reportExports } from './report-export.ts';
import { salesDocumentPdf } from './sales-document-pdf.ts';
import type { Health } from './health.ts';
import { startLoop, type Outcome } from './loop.ts';

export interface Resources {
  tenantId: string;
  /** LAVIN_WEB_URL: base of public pages unless the tenant sets one (T-512). */
  webUrl: string;
  lavin: pg.Pool;
  /** Flowable engine database; null keeps the engine relay off. */
  engine: pg.Pool | null;
  bus: EventBus;
  flowable: FlowableClient | null;
  crm: { client: CortezaClient; repository: CrmRepository } | null;
  /** BPM service tasks (external worker); null keeps them off. */
  external: ExternalWorker | null;
  /** Email and Bot API senders (null keeps them off); `media` only with an object store (T-204). */
  channels: {
    email: EmailSendDeps;
    bot: BotSendDeps;
    media: MediaDeps | null;
    imapPollMs: number;
  } | null;
  /** Deferred antivirus scan of attachments (T-117); null without S3 + clamd. */
  attachmentScan: ScanDeps | null;
  /** Call recording retention (T-218); null without an object store. */
  recordingRetention: RetentionDeps | null;
  /** Knowledge ingestion (T-304); null without object storage and the AI gateway. */
  knowledgeIngestion: IngestDeps | null;
  /** Template renders (T-317); null without object storage. */
  contentRender: Omit<RenderJobDeps, 'render'> | null;
  /** Sandboxed FFmpeg jobs (T-516); null without MEDIA_JOBS_DIR and object storage. */
  mediaJobs: MediaRunDeps | null;
  /** Call transcription (T-522); null without object storage, the KEK or the AI gateway. */
  callTranscription: CallTranscriptionDeps | null;
  /** CSV exports of the dashboard (T-331); null without object storage. */
  reportExport: ExportJobDeps | null;
  /** AI first responder in channel conversations (T-309); null without the AI gateway. */
  aiResponder: AssistDeps | null;
  /** AD sync (T-345); null without the Keycloak admin client. */
  directorySync: DirectorySyncDeps | null;
  pollMs: number;
}

const ENGINE_BATCH = 100;
const CRM_POLL_MS = 500;
const CRM_RECONCILE_MS = 15 * 60_000;
const SCAN_IDLE_MS = 60_000;
const RETENTION_IDLE_MS = 60 * 60_000;
const KNOWLEDGE_IDLE_MS = 5_000;
const INBOX_SLA_MS = 30_000;
const INBOX_SLA_BATCH = 100;
const CRM_ENTITIES: CrmEntity[] = ['lead', 'account', 'contact', 'deal'];

function engineRelay(resources: Resources, health: Health): Running | null {
  const { engine, lavin, tenantId } = resources;
  if (!engine) return null;
  return startLoop({
    step: async () =>
      (await relayEngineEvents(engine, lavin, tenantId, ENGINE_BATCH)) === ENGINE_BATCH,
    idleMs: resources.pollMs,
    report: health.reporter('engine-relay'),
  });
}

function outboxRelay(resources: Resources, health: Health): Promise<Running> {
  const report = health.reporter('outbox-relay');
  return startRelay({
    pool: resources.lavin,
    publish: jetStreamPublisher(resources.bus.js),
    onError: (error) => report({ ok: false, error }),
    onBatch: (result) => {
      if (!result.failed) report({ ok: true });
    },
  });
}

function tracked(handler: EventHandler, report: (outcome: Outcome) => void): EventHandler {
  return async (event, tx) => {
    try {
      await handler(event, tx);
      report({ ok: true });
    } catch (error) {
      report({ ok: false, error });
      throw error; // consume() naks with backoff, then dead-letters
    }
  };
}

/** One durable consumer per channel: a failing channel retries alone (backoff, then DLQ). */
function channelConsumers(channels: Resources['channels']): ConsumerDefinition[] {
  if (!channels) return [];
  return [
    {
      consumer: 'channel-email',
      eventTypes: [SEND_REQUESTED_EVENT],
      handler: emailSendHandler(channels.email),
    },
    {
      consumer: 'channel-webchat',
      eventTypes: [SEND_REQUESTED_EVENT],
      handler: webchatSendHandler(channels.bot),
    },
    ...(['bale', 'telegram', 'rubika'] as const).map((provider) => ({
      consumer: `channel-${provider}`,
      eventTypes: [SEND_REQUESTED_EVENT],
      handler: botSendHandler(channels.bot, provider),
    })),
  ];
}

function consumers(
  resources: Resources,
  health: Health,
  extra: ConsumerDefinition[],
): Promise<Running[]> {
  const definitions = [
    ...extra,
    ...backgroundConsumers(resources.flowable, resources.aiResponder),
    ...(resources.flowable
      ? [documentConsumer(resources.tenantId, resources.flowable, salesDocumentPdf)]
      : []),
    ...channelConsumers(resources.channels),
  ];
  if (resources.crm)
    definitions.push(
      leadScoringConsumer(resources.tenantId, resources.crm.repository),
      customerGroupConsumer(resources.tenantId),
    );
  return Promise.all(
    definitions.map((definition) =>
      consume({
        bus: resources.bus,
        pool: resources.lavin,
        consumer: definition.consumer,
        eventTypes: definition.eventTypes,
        handler: tracked(definition.handler, health.reporter(definition.consumer)),
      }),
    ),
  );
}

function projectionTarget(resources: Resources): ProjectionTarget | null {
  const { crm, lavin, tenantId } = resources;
  return crm ? { client: crm.client, crm: crm.repository, pool: lavin, tenantId } : null;
}

function crmProjector(resources: Resources, health: Health): Running | null {
  const target = projectionTarget(resources);
  if (!target) return null;
  return startLoop({
    step: async () => {
      for (const entity of CRM_ENTITIES) await syncEntity(target, entity);
      return false;
    },
    idleMs: CRM_POLL_MS,
    report: health.reporter('crm-projector'),
  });
}

/** ADR-006 §4: count check per entity, full re-read on a mismatch. */
function crmReconciliation(resources: Resources, health: Health): Running | null {
  const target = projectionTarget(resources);
  if (!target) return null;
  let started = false;
  return startLoop({
    step: async () => {
      // First run after one interval: at boot the projector is still catching up.
      if (started) for (const entity of CRM_ENTITIES) await reconcileEntity(target, entity);
      started = true;
      return false;
    },
    idleMs: CRM_RECONCILE_MS,
    report: health.reporter('crm-reconcile'),
  });
}

function attachmentScan(resources: Resources, health: Health): Running | null {
  const deps = resources.attachmentScan;
  if (!deps) return null;
  return startLoop({
    step: () => scanPendingAttachments(deps),
    idleMs: SCAN_IDLE_MS,
    report: health.reporter('attachment-scan'),
  });
}

function recordingRetention(resources: Resources, health: Health): Running | null {
  const deps = resources.recordingRetention;
  if (!deps) return null;
  return startLoop({
    step: () => purgeExpiredRecordings(deps),
    idleMs: RETENTION_IDLE_MS,
    report: health.reporter('recording-retention'),
  });
}

function knowledgeIngestion(resources: Resources, health: Health): Running | null {
  const deps = resources.knowledgeIngestion;
  if (!deps) return null;
  return startLoop({
    step: () => ingestPendingDocuments(deps),
    idleMs: KNOWLEDGE_IDLE_MS,
    report: health.reporter('knowledge-ingest'),
  });
}

/** T-209: first-response SLA breaches of inbox conversations (one event per breach). */
function inboxSla(resources: Resources, health: Health): Running {
  return startLoop({
    step: async () => (await markSlaBreaches(resources.lavin, INBOX_SLA_BATCH)) === INBOX_SLA_BATCH,
    idleMs: INBOX_SLA_MS,
    report: health.reporter('inbox-sla'),
  });
}

export async function startJobs(resources: Resources, health: Health): Promise<Running[]> {
  const analytics = analyticsRefresh(resources, health);
  const jobs = [
    engineRelay(resources, health),
    await outboxRelay(resources, health),
    ...(await consumers(resources, health, [analytics.consumer, ...marketingConsumers(resources)])),
    crmProjector(resources, health),
    crmReconciliation(resources, health),
    attachmentScan(resources, health),
    recordingRetention(resources, health),
    knowledgeIngestion(resources, health),
    knowledgeGate(resources, health),
    productionEval(resources, health),
    contentRenders(resources.contentRender, health),
    mediaJobs(resources.mediaJobs, health),
    callTranscription(resources.callTranscription, health),
    // the first responder's deps: the database and the AI gateway are all it needs
    callAnalysis(resources.aiResponder, health),
    reportExports(resources.reportExport, health),
    contentPublishing(resources, health),
    campaignRun(resources, health),
    contentMetrics(resources, health),
    analytics.job,
    forecastSnapshots(resources, health),
    ...marketingLoops(resources, health),
    channelHealth(resources.channels, health),
    inboxSla(resources, health),
    directorySync(resources.directorySync, health),
    ...channelMaintenance(resources.channels, health),
    ...(resources.external ? startExternalJobs(resources.external, health) : []),
  ];
  return jobs.filter((job): job is Running => job !== null);
}
