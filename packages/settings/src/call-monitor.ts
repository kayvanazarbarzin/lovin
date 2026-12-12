// Supervisor monitor policy (T-521, PRD CTI-007): whether the agent is told when a supervisor
// listens to, whispers to or barges into their call. On by default; a tenant may turn it off where
// its staff policy allows silent monitoring.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const MONITOR_NOTICE_KEY = 'cti.monitor_notify_agent';
export const monitorNoticeSchema = z.boolean();

export const MONITOR_NOTICE_DEFINITION: SettingDefinition = {
  key: MONITOR_NOTICE_KEY,
  valueType: 'bool',
  scope: 'tenant',
  sensitivity: 'sensitive',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  defaultValue: true,
  labelFa: 'اطلاع به کارشناس هنگام شنود، نجوا یا ورود سرپرست به تماس',
};
