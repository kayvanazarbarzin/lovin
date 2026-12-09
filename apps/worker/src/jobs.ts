// The worker's jobs (ADR-002 §5, ADR-001 §4): engine `lavin_outbox` → evnt.outbox, evnt.outbox →
// NATS, the API modules' consumers (inbox-deduplicated), the Corteza projection and its reconciliation. Every job
// reports to the health registry; stopping a job lets its current batch finish.
import {
  backgroundConsumers,
  documentConsumer,
  ingestPendingDocuments,
  leadScoringConsumer,
  markSlaBreaches,
  purgeExpiredRecordings,
  scanPendingAttachments,
  type AssistDeps,
  type ConsumerDefinition,
  type IngestDeps,
  type RenderJobDeps,
  type RetentionDeps,
  type ScanDeps,
} from '@lavin/api';
import {
  botSendHandler,
  checkChannelHealth,
  emailSendHandler,
  fetchInboundMedia,
  markStuckSends,
  pollMailboxes,
  pollRubika,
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
import { startExternalJobs, type ExternalWorker } from './external-jobs.ts';
import { campaignRun } from './campaign-run.ts';
import { contentMetrics } from './content-metrics.ts';
import { contentPublishing } from './content-publish.ts';
import { contentRenders } from './content-render.ts';
import { salesDocumentPdf } from './sales-document-pdf.ts';
import type { Health } from './health.ts';
import { startLoop, type Outcome } from './loop.ts';

export interface Resources {
  tenantId: string;
  lavin: pg.Pool;
  /** Flowable engine database; null keeps the engine relay off. */
  engine: pg.Pool | null;
  bus: EventBus;
  flowable: FlowableClient | null;
  crm: { client: CortezaClient; repository: CrmRepository } | null;
  /** BPM service tasks (external worker); null keeps them off. */
  external: ExternalWorker | null;
  /** Email and Bot API (Bale, Telegram) senders; null keeps them off. */
  /** `media`: inbound file download, only with an object store (T-204). */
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
  /** AI first responder in channel conversations (T-309); null without the AI gateway. */
  aiResponder: AssistDeps | null;
  pollMs: number;
}

const ENGINE_BATCH = 100;
const CRM_POLL_MS = 500;
const CRM_RECONCILE_MS = 15 * 60_000;
const SCAN_IDLE_MS = 60_000;
const RETENTION_IDLE_MS = 60 * 60_000;
const KNOWLEDGE_IDLE_MS = 5_000;
const CHANNEL_HEALTH_MS = 60_000;
const CHANNEL_MEDIA_MS = 5_000;
const MEDIA_BATCH = 20;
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

function consumers(resources: Resources, health: Health): Promise<Running[]> {
  const definitions = [
    ...backgroundConsumers(resources.flowable, resources.aiResponder),
    ...(resources.flowable
      ? [documentConsumer(resources.tenantId, resources.flowable, salesDocumentPdf)]
      : []),
    ...channelConsumers(resources.channels),
  ];
  if (resources.crm)
    definitions.push(leadScoringConsumer(resources.tenantId, resources.crm.repository));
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

/** PRD §8.1 `health()`: every active channel account, once a minute (T-201). */
function channelHealth(resources: Resources, health: Health): Running | null {
  const channels = resources.channels;
  if (!channels) return null;
  return startLoop({
    step: async () => {
      await checkChannelHealth(channels.bot);
      return false;
    },
    idleMs: CHANNEL_HEALTH_MS,
    report: health.reporter('channel-health'),
  });
}

/** Inbound pollers: Rubika accounts in polling mode (T-205), IMAP of email accounts (T-206). */
function inboundPollers(channels: NonNullable<Resources['channels']>, health: Health): Running[] {
  const rubika = startLoop({
    step: async () => (await pollRubika(channels.bot)) > 0,
    idleMs: CHANNEL_MEDIA_MS,
    report: health.reporter('channel-rubika-poll'),
  });
  const imap = startLoop({
    step: async () => {
      await pollMailboxes(channels.bot.pool, channels.bot.kek);
      return false;
    },
    idleMs: channels.imapPollMs,
    report: health.reporter('channel-imap'),
  });
  return [rubika, imap];
}

/** T-204: inbound media downloads and the stuck-send marker (never a second automatic send). */
function channelMaintenance(resources: Resources, health: Health): Running[] {
  const channels = resources.channels;
  if (!channels) return [];
  const { media } = channels;
  const stuck = startLoop({
    step: async () => {
      await markStuckSends(channels.bot.pool);
      return false;
    },
    idleMs: CHANNEL_HEALTH_MS,
    report: health.reporter('channel-stuck'),
  });
  const pollers = inboundPollers(channels, health);
  if (!media) return [stuck, ...pollers];
  const fetcher = startLoop({
    step: async () => (await fetchInboundMedia(media, MEDIA_BATCH)) === MEDIA_BATCH,
    idleMs: CHANNEL_MEDIA_MS,
    report: health.reporter('channel-media'),
  });
  return [stuck, ...pollers, fetcher];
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
  const jobs = [
    engineRelay(resources, health),
    await outboxRelay(resources, health),
    ...(await consumers(resources, health)),
    crmProjector(resources, health),
    crmReconciliation(resources, health),
    attachmentScan(resources, health),
    recordingRetention(resources, health),
    knowledgeIngestion(resources, health),
    contentRenders(resources.contentRender, health),
    contentPublishing(resources, health),
    campaignRun(resources, health),
    contentMetrics(resources, health),
    channelHealth(resources, health),
    inboxSla(resources, health),
    ...channelMaintenance(resources, health),
    ...(resources.external ? startExternalJobs(resources.external, health) : []),
  ];
  return jobs.filter((job): job is Running => job !== null);
}
