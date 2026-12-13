// Reads the tenant's recording retention (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import {
  RECORDING_RETENTION_DEFAULT,
  RECORDING_RETENTION_KEY,
  recordingRetentionSchema,
  TRANSCRIPTION_QUEUES_KEY,
  transcriptionQueuesSchema,
} from './call-recording.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active retention in days, else the default. */
export async function readRecordingRetention(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [RECORDING_RETENTION_KEY]);
  const parsed = recordingRetentionSchema.safeParse(values.get(RECORDING_RETENTION_KEY)?.value);
  return parsed.success ? parsed.data : RECORDING_RETENTION_DEFAULT;
}

/** The queues whose recorded calls are transcribed; null = every recorded call (the default). */
export async function readTranscriptionQueues(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [TRANSCRIPTION_QUEUES_KEY]);
  const parsed = transcriptionQueuesSchema.safeParse(values.get(TRANSCRIPTION_QUEUES_KEY)?.value);
  return parsed.success && parsed.data.mode === 'queues' ? parsed.data.queues : null;
}
