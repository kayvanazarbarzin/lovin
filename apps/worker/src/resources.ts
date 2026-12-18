// What the worker's jobs run with (assembled in worker.ts): the database pools, the bus and each
// optional job's dependencies; a null slot keeps that job off.
import type {
  AssistDeps,
  CallTranscriptionDeps,
  DirectorySyncDeps,
  ExportJobDeps,
  IngestDeps,
  MediaRunDeps,
  PluginEventDeliveryDeps,
  RenderJobDeps,
  RetentionDeps,
  ScanDeps,
} from '@lavin/api';
import type { BotSendDeps, EmailSendDeps, MediaDeps } from '@lavin/channel-gateway';
import type { CortezaClient, CrmRepository } from '@lavin/crm-adapter';
import type { EventBus } from '@lavin/events';
import type { FlowableClient } from '@lavin/workflow-facade';
import type pg from 'pg';
import type { ExternalWorker } from './external-jobs.ts';
import type { MeetingRecordingJobs } from './meeting-recordings.ts';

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
  /** Meeting recordings from Jibri and their retention (T-543). */
  meetingRecordings: MeetingRecordingJobs;
  /** Event deliveries to plugins (T-546). */
  pluginEvents: PluginEventDeliveryDeps;
  /** CSV exports of the dashboard (T-331); null without object storage. */
  reportExport: ExportJobDeps | null;
  /** AI first responder in channel conversations (T-309); null without the AI gateway. */
  aiResponder: AssistDeps | null;
  /**
   * AD sync (T-345) and the break-glass sign-in watch (T-563); null without the Keycloak admin
   * client.
   */
  directorySync: DirectorySyncDeps | null;
  pollMs: number;
}
