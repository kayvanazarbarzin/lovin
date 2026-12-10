// Backup settings (T-413, NFR-007), read by the backup agent on every tick: whether and how often it
// takes base backups (the WAL archive runs continuously in between), how many sets it keeps, and
// the folder under its backup root (a local disk or NAS mounted into the agent at install time). All
// critical: stopping backups, shortening retention or moving the repository needs a second approver.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const BACKUP_SCHEDULE_KEY = 'ops.backup_schedule';
export const BACKUP_RETENTION_KEY = 'ops.backup_retention';
export const BACKUP_TARGET_KEY = 'ops.backup_target';

export const backupScheduleSchema = z.strictObject({
  enabled: z.boolean(),
  /** Minutes between base backups. */
  interval_minutes: z.int().min(1).max(10_080),
  /** Every n-th base backup is full, the others incremental. */
  full_every: z.int().min(1).max(100),
});
export const backupRetentionSchema = z.strictObject({
  /** Full PostgreSQL backups kept, with their incrementals and the WAL they need. */
  full_backups: z.int().min(1).max(100),
  /** File snapshots kept. */
  file_snapshots: z.int().min(1).max(1000),
});
/** A folder under the backup root: plain segments, never absolute, hidden, `.` or `..`. */
export const backupTargetSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/);

export type BackupSchedule = z.infer<typeof backupScheduleSchema>;
export type BackupRetention = z.infer<typeof backupRetentionSchema>;

export const DEFAULT_SCHEDULE: BackupSchedule = {
  enabled: false,
  interval_minutes: 1440,
  full_every: 7,
};
export const DEFAULT_RETENTION: BackupRetention = { full_backups: 4, file_snapshots: 30 };
export const DEFAULT_TARGET = 'lavin';

const common = {
  scope: 'global',
  sensitivity: 'critical',
  requiresRestart: false,
  requiredPermission: 'admin.deploy.request',
} as const;

export const BACKUP_DEFINITIONS: readonly SettingDefinition[] = [
  {
    ...common,
    key: BACKUP_SCHEDULE_KEY,
    valueType: 'json',
    defaultValue: DEFAULT_SCHEDULE,
    labelFa: 'زمان‌بندی پشتیبان‌گیری',
  },
  {
    ...common,
    key: BACKUP_RETENTION_KEY,
    valueType: 'json',
    defaultValue: DEFAULT_RETENTION,
    labelFa: 'نگه‌داری پشتیبان‌ها',
  },
  {
    ...common,
    key: BACKUP_TARGET_KEY,
    valueType: 'string',
    defaultValue: DEFAULT_TARGET,
    labelFa: 'پوشهٔ مقصد پشتیبان‌ها (زیر ریشهٔ پشتیبان)',
  },
];

export const BACKUP_SCHEMAS: Record<string, z.ZodType> = {
  [BACKUP_SCHEDULE_KEY]: backupScheduleSchema,
  [BACKUP_RETENTION_KEY]: backupRetentionSchema,
  [BACKUP_TARGET_KEY]: backupTargetSchema,
};
