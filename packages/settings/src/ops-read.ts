// Reads the active operations settings (T-351): log level (applied live by the API) and the OTLP
// endpoint (read once when a process starts). Unset or unreadable values mean the defaults.
import type { z } from 'zod';
import {
  BACKUP_RETENTION_KEY,
  BACKUP_SCHEDULE_KEY,
  BACKUP_TARGET_KEY,
  backupRetentionSchema,
  backupScheduleSchema,
  backupTargetSchema,
  DEFAULT_RETENTION,
  DEFAULT_SCHEDULE,
  DEFAULT_TARGET,
  type BackupRetention,
  type BackupSchedule,
} from './backup.ts';
import { endpointUrl } from './file-endpoints.ts';
import { NO_TENANT } from './integration-endpoints-read.ts';
import {
  ALERT_CONTACT_KEY,
  alertContactSchema,
  LOG_LEVEL_KEY,
  LOG_LEVELS,
  TELEMETRY_ENDPOINT_KEY,
  WORKER_CONCURRENCY_DEFAULT,
  WORKER_CONCURRENCY_KEY,
  workerConcurrencySchema,
  type LogLevel,
  type WorkerConcurrency,
} from './ops.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

export interface OpsSettings {
  logLevel: LogLevel;
  /** null: OTEL_EXPORTER_OTLP_ENDPOINT from `.env` (or no export) applies. */
  telemetryEndpoint: string | null;
}

export async function readOpsSettings(db: Database): Promise<OpsSettings> {
  const keys = [LOG_LEVEL_KEY, TELEMETRY_ENDPOINT_KEY];
  const values = await activeValues(db, NO_TENANT, 'prod', keys);
  const level = values.get(LOG_LEVEL_KEY)?.value;
  const endpoint = endpointUrl.safeParse(values.get(TELEMETRY_ENDPOINT_KEY)?.value);
  return {
    logLevel: LOG_LEVELS.find((known) => known === level) ?? 'info',
    telemetryEndpoint: endpoint.success ? endpoint.data : null,
  };
}

/** The active `ops.worker_concurrency` (T-529), else one job at a time. */
export async function readWorkerConcurrency(db: Database): Promise<WorkerConcurrency> {
  const values = await activeValues(db, NO_TENANT, 'prod', [WORKER_CONCURRENCY_KEY]);
  const parsed = workerConcurrencySchema.safeParse(values.get(WORKER_CONCURRENCY_KEY)?.value);
  return parsed.success ? parsed.data : WORKER_CONCURRENCY_DEFAULT;
}

/** The active `ops.alert_contact` addresses (T-412); none when unset or unreadable. */
export async function readAlertContacts(db: Database): Promise<string[]> {
  const values = await activeValues(db, NO_TENANT, 'prod', [ALERT_CONTACT_KEY]);
  const parsed = alertContactSchema.safeParse(values.get(ALERT_CONTACT_KEY)?.value);
  return parsed.success ? parsed.data : [];
}

export interface BackupSettings {
  schedule: BackupSchedule;
  retention: BackupRetention;
  target: string;
}

/** The active backup settings (T-413); an unset or unreadable value means its default. */
export async function readBackupSettings(db: Database): Promise<BackupSettings> {
  const keys = [BACKUP_SCHEDULE_KEY, BACKUP_RETENTION_KEY, BACKUP_TARGET_KEY];
  const values = await activeValues(db, NO_TENANT, 'prod', keys);
  const read = <T>(key: string, schema: z.ZodType<T>, fallback: T): T => {
    const parsed = schema.safeParse(values.get(key)?.value);
    return parsed.success ? parsed.data : fallback;
  };
  return {
    schedule: read(BACKUP_SCHEDULE_KEY, backupScheduleSchema, DEFAULT_SCHEDULE),
    retention: read(BACKUP_RETENTION_KEY, backupRetentionSchema, DEFAULT_RETENTION),
    target: read(BACKUP_TARGET_KEY, backupTargetSchema, DEFAULT_TARGET),
  };
}
