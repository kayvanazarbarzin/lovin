// Smart publishing (T-528, PRD §4 P1 «انتشار هوشمند»; with `feature.content.smart_publish`): best
// publication times per channel come from the engagement rate (clicks ÷ impressions) of what was
// published in the last `lookback_days`, per weekday and hour in the tenant's time zone. A slot
// counts only with `min_samples` publications; with no such slot the scheduler offers
// `default_slots` and says the data is thin. Weekday 0 = Sunday … 6 = Saturday.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const SMART_PUBLISH_KEY = 'content.smart_publish';

const slot = z.strictObject({ weekday: z.int().min(0).max(6), hour: z.int().min(0).max(23) });

export const smartPublishSchema = z.strictObject({
  lookback_days: z.int().min(7).max(365),
  min_samples: z.int().min(1).max(1000),
  default_slots: z.array(slot).min(1).max(14),
});
export type SmartPublish = z.infer<typeof smartPublishSchema>;

export const SMART_PUBLISH_DEFAULT: SmartPublish = {
  lookback_days: 90,
  min_samples: 3,
  default_slots: [
    { weekday: 6, hour: 10 },
    { weekday: 1, hour: 12 },
    { weekday: 3, hour: 19 },
  ],
};

export const SMART_PUBLISH_DEFINITION: SettingDefinition = {
  key: SMART_PUBLISH_KEY,
  valueType: 'json',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
  defaultValue: SMART_PUBLISH_DEFAULT,
  labelFa: 'پیشنهاد بهترین زمان انتشار',
};
