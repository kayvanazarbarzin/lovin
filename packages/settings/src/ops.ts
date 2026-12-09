// Installation-wide operations settings (moved out of catalog.ts to keep it within the file limit).
// T-351: the API applies the log level live; the telemetry endpoint is read when a process starts.
import type { SettingDefinition } from './definition.ts';

export const LOG_LEVEL_KEY = 'ops.log_level';
export const TELEMETRY_ENDPOINT_KEY = 'ops.telemetry_endpoint';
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
];
