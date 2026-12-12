// Marketing settings (T-321, T-506).
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

/**
 * Base of printed short links (`<base>/l/<code>`); unset = the web URL of the installation. The
 * redirect resolves codes on any host, so changing it changes only how links are printed; links
 * already out keep working while the old host still reaches Lavin.
 */
export const SHORT_LINK_BASE_DEFINITION: SettingDefinition = {
  key: 'marketing.short_link_base_url',
  valueType: 'url',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  labelFa: 'نشانی پایهٔ لینک‌های کوتاه',
};

/**
 * Attribution models (T-506, MKT-008): touches older than `lookback_days` before a deal was won
 * get no credit; time-decay halves a touch's weight every `half_life_days` before the win.
 */
export const ATTRIBUTION_KEY = 'marketing.attribution';
export const attributionSchema = z.strictObject({
  lookback_days: z.int().min(1).max(365),
  half_life_days: z.int().min(1).max(180),
});
export type AttributionSettings = z.infer<typeof attributionSchema>;
export const ATTRIBUTION_DEFAULT: AttributionSettings = { lookback_days: 90, half_life_days: 7 };

export const ATTRIBUTION_DEFINITION: SettingDefinition = {
  key: ATTRIBUTION_KEY,
  valueType: 'json',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  defaultValue: ATTRIBUTION_DEFAULT,
  labelFa: 'پنجرهٔ بازنگری و نیمه‌عمر مدل‌های انتساب',
};

/**
 * Quiet hours (T-515, MKT-011): no nurture message goes out between `start` and `end` (HH:MM in
 * the tenant's time zone; start after end spans midnight); a message due then waits for `end`.
 * Unset = no quiet hours.
 */
export const QUIET_HOURS_KEY = 'marketing.quiet_hours';
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u);
export const quietHoursSchema = z
  .strictObject({ start: clock, end: clock })
  .refine((value) => value.start !== value.end, { message: 'start and end must differ' });
export type QuietHours = z.infer<typeof quietHoursSchema>;

export const QUIET_HOURS_DEFINITION: SettingDefinition = {
  key: QUIET_HOURS_KEY,
  valueType: 'json',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  labelFa: 'ساعات سکوت پیام‌های بازاریابی',
};
