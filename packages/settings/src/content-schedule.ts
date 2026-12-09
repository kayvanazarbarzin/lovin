// Content schedule freeze (PRD MKT-004/MKT-005, T-323; owner rule 2026-12-09): moving a scheduled
// publication whose current or new time is less than this many hours away goes back to brand/legal
// approval; outside that window only the time changes. 0 = never.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const SCHEDULE_FREEZE_KEY = 'content.schedule_freeze_hours';
export const scheduleFreezeSchema = z.int().min(0).max(720);
export const SCHEDULE_FREEZE_DEFAULT = 48;

export const SCHEDULE_FREEZE_DEFINITION: SettingDefinition = {
  key: SCHEDULE_FREEZE_KEY,
  valueType: 'int',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  defaultValue: SCHEDULE_FREEZE_DEFAULT,
  labelFa: 'پنجرهٔ فریز پیش از انتشار محتوا (ساعت)',
};
