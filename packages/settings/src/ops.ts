// Installation-wide operations settings (moved out of catalog.ts to keep it within the file limit).
// T-351: the API applies the log level live; the telemetry endpoint is read when a process starts.
// T-412: the worker mails Alertmanager's alerts to `ops.alert_contact`, read on every alert.
import { z } from 'zod';
import { BACKUP_DEFINITIONS, BACKUP_SCHEMAS } from './backup.ts';
import type { SettingDefinition } from './definition.ts';

export const LOG_LEVEL_KEY = 'ops.log_level';
export const TELEMETRY_ENDPOINT_KEY = 'ops.telemetry_endpoint';
export const ALERT_CONTACT_KEY = 'ops.alert_contact';
/** Jobs per busy round of the worker's queue families (T-529); read before every round. */
export const WORKER_CONCURRENCY_KEY = 'ops.worker_concurrency';
export const workerConcurrencySchema = z.strictObject({
  render: z.int().min(1).max(8),
  export: z.int().min(1).max(4),
});
export type WorkerConcurrency = z.infer<typeof workerConcurrencySchema>;
export const WORKER_CONCURRENCY_DEFAULT: WorkerConcurrency = { render: 1, export: 1 };
/** Who gets the alert mails (incident contact): e-mail addresses, at most 20. */
export const alertContactSchema = z.array(z.email().max(254)).max(20);
export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const OPS_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: LOG_LEVEL_KEY,
    valueType: 'enum',
    options: LOG_LEVELS,
    scope: 'global',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.deploy.request',
    defaultValue: 'info',
    labelFa: 'سطح ثبت رویدادها',
  },
  {
    key: 'ops.public_base_url',
    valueType: 'url',
    scope: 'global',
    sensitivity: 'critical',
    // Read live for webhook URLs and unsubscribe links (T-350).
    requiresRestart: false,
    requiredPermission: 'admin.deploy.request',
    labelFa: 'نشانی عمومی سامانه',
  },
  {
    // OTLP/HTTP collector; traces carry correlation ids only. Critical: it decides where they go.
    key: TELEMETRY_ENDPOINT_KEY,
    valueType: 'url',
    scope: 'global',
    sensitivity: 'critical',
    requiresRestart: true,
    requiredPermission: 'admin.deploy.request',
    labelFa: 'نشانی گردآورندهٔ تله‌متری (OTLP)',
  },
  {
    // Sensitive: it decides who learns about outages (and their details).
    key: ALERT_CONTACT_KEY,
    valueType: 'json',
    scope: 'global',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.deploy.request',
    defaultValue: [],
    labelFa: 'نشانی‌های ایمیل دریافت هشدارهای عملیاتی',
  },
  {
    // Capacity, not security: more parallel renders/exports load the host (media stays 1, ADR-010).
    key: WORKER_CONCURRENCY_KEY,
    valueType: 'json',
    scope: 'global',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.deploy.request',
    defaultValue: WORKER_CONCURRENCY_DEFAULT,
    labelFa: 'هم‌زمانی کارهای پس‌زمینه (رندر محتوا، خروجی گزارش)',
  },
  ...BACKUP_DEFINITIONS,
];

export const OPS_SCHEMAS: Record<string, z.ZodType> = {
  [ALERT_CONTACT_KEY]: alertContactSchema,
  [WORKER_CONCURRENCY_KEY]: workerConcurrencySchema,
  ...BACKUP_SCHEMAS,
};
