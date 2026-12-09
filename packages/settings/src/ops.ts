// Installation-wide operations settings (moved out of catalog.ts to keep it within the file limit).
import type { SettingDefinition } from './definition.ts';

export const OPS_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: 'ops.log_level',
    valueType: 'enum',
    options: ['error', 'warn', 'info', 'debug'],
    scope: 'global',
    sensitivity: 'sensitive',
    requiresRestart: true,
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
];
