// Reads the tenant's recording retention (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import {
  RECORDING_RETENTION_DEFAULT,
  RECORDING_RETENTION_KEY,
  recordingRetentionSchema,
} from './call-recording.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active retention in days, else the default. */
export async function readRecordingRetention(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [RECORDING_RETENTION_KEY]);
  const parsed = recordingRetentionSchema.safeParse(values.get(RECORDING_RETENTION_KEY)?.value);
  return parsed.success ? parsed.data : RECORDING_RETENTION_DEFAULT;
}
