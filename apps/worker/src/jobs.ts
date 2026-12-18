// The worker's jobs (ADR-002 §5, ADR-001 §4): engine `lavin_outbox` → evnt.outbox, evnt.outbox →
// NATS, the API modules' consumers (inbox-deduplicated), the Corteza projection and its reconciliation. Every job
// reports to the health registry; stopping a job lets its current batch finish.
import {
  backgroundConsumers,
  customerGroupConsumer,
  dealAmountConsumer,
  documentConsumer,
  ingestPendingDocuments,
  leadScoringConsumer,
  markSlaBreaches,
  purgeExpiredHandoffTurns,
  purgeExpiredRecordings,
  scanPendingAttachments,
  type ConsumerDefinition,
} from '@lavin/api';
import {
  botSendHandler,
  emailSendHandler,
  webchatSendHandler,
  SEND_REQUESTED_EVENT,
} from '@lavin/channel-gateway';
import {
  assignUnits,
  reconcileEntity,
  syncEntity,
  type CrmEntity,
  type ProjectionTarget,
} from '@lavin/crm-adapter';
import {
  consume,
  jetStreamPublisher,
  startRelay,
  type EventHandler,
  type Running,
} from '@lavin/events';
import { relayEngineEvents } from '@lavin/workflow-facade';
import { analyticsRefresh } from './analytics-refresh.ts';
import { breakGlassWatch } from './break-glass-watch.ts';
import { channelHealth, channelMaintenance } from './channel-jobs.ts';
import { startExternalJobs } from './external-jobs.ts';
import { campaignRun } from './campaign-run.ts';
import { contentMetrics } from './content-metrics.ts';
import { contentPublishing } from './content-publish.ts';
import { contentRenders } from './content-render.ts';
import { directorySync } from './directory-sync.ts';
import {
  adConnectorPull,
  erpSync,
  erpWriteSender,
  marketingConsumers,
  marketingLoops,
} from './marketing-loops.ts';
import { callAnalysis } from './call-analysis.ts';
import { callTranscription } from './call-transcription.ts';
import { mediaJobs } from './media-jobs.ts';
import { meetingRecordings } from './meeting-recordings.ts';
import { pluginEvents } from './plugin-events.ts';
import { forecastSnapshots } from './forecast-snapshot.ts';
import { knowledgeGate } from './knowledge-gate.ts';
import { productionEval } from './production-eval.ts';
import { reportExports } from './report-export.ts';
import { salesDocumentPdf } from './sales-document-pdf.ts';
import type { Health } from './health.ts';
import { startLoop, type Outcome } from './loop.ts';
import type { Resources } from './resources.ts';

const ENGINE_BATCH = 100;
const CRM_POLL_MS = 500;
const CRM_RECONCILE_MS = 15 * 60_000;
const SCAN_IDLE_MS = 60_000;
const RETENTION_IDLE_MS = 60 * 60_000;
const KNOWLEDGE_IDLE_MS = 5_000;
const INBOX_SLA_MS = 30_000;
const INBOX_SLA_BATCH = 100;
const CRM_ENTITIES: CrmEntity[] = ['lead', 'account', 'contact', 'deal'];
const UNIT_ENTITIES: CrmEntity[] = ['account', 'contact'];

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
    ...(['bale', 'telegram', 'rubika', 'plugin', 'kavenegar', 'sms_http'] as const).map(
      (provider) => ({
        consumer: `channel-${provider}`,
        eventTypes: [SEND_REQUESTED_EVENT],
        handler: botSendHandler(channels.bot, provider),
      }),
    ),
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
      dealAmountConsumer(resources.tenantId, resources.crm.repository),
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

/**
 * ADR-006 §4: count check per entity, full re-read on a mismatch. T-566: every run, from boot on,
 * also gives contacts and accounts with a team but no business unit their team's unit.
 */
function crmReconciliation(resources: Resources, health: Health): Running | null {
  const target = projectionTarget(resources);
  if (!target) return null;
  let started = false;
  return startLoop({
    step: async () => {
      for (const entity of UNIT_ENTITIES) await assignUnits(target, entity);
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

/** T-559: a voice bot's hand-off turns are cleared with the recording retention. */
function handoffRetention(resources: Resources, health: Health): Running {
  return startLoop({
    step: () => purgeExpiredHandoffTurns(resources.lavin),
    idleMs: RETENTION_IDLE_MS,
    report: health.reporter('handoff-retention'),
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
    handoffRetention(resources, health),
    knowledgeIngestion(resources, health),
    knowledgeGate(resources, health),
    productionEval(resources, health),
    contentRenders(resources.contentRender, health),
    mediaJobs(resources.mediaJobs, health),
    callTranscription(resources.callTranscription, health),
    ...meetingRecordings(resources.meetingRecordings, health),
    pluginEvents(resources.pluginEvents, health),
    // the first responder's deps: the database and the AI gateway are all it needs
    callAnalysis(resources.aiResponder, health),
    reportExports(resources.reportExport, health),
    contentPublishing(resources, health),
    campaignRun(resources, health),
    contentMetrics(resources, health),
    analytics.job,
    forecastSnapshots(resources, health),
    ...marketingLoops(resources, health),
    adConnectorPull(resources.channels?.bot ?? null, health),
    erpSync(resources.channels?.bot ?? null, health),
    erpWriteSender(resources.channels?.bot ?? null, health),
    channelHealth(resources.channels, health),
    inboxSla(resources, health),
    directorySync(resources.directorySync, health),
    breakGlassWatch(resources.directorySync, health),
    ...channelMaintenance(resources.channels, health),
    ...(resources.external ? startExternalJobs(resources.external, health) : []),
  ];
  return jobs.filter((job): job is Running => job !== null);
}
