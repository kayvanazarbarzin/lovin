// Production sample evaluation (T-524, PRD EVL-008; behind `feature.eval.production`): which
// production answers are sampled into EVAL and how often a scored run of them starts. The first
// rule whose given fields all match a call (purpose = prompt key, channel, team) decides: the call
// is sampled with probability `rate` while that rule has fewer than `daily_max` samples today
// (UTC). No rule, no sample. `suite_key` names the tenant's suite (and its rubric and owner) that
// the scheduled runs are added to; without it samples are kept but not run.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const PRODUCTION_SAMPLING_KEY = 'eval.production_sampling';

const rule = z.strictObject({
  purpose: z
    .string()
    .regex(/^[a-z][a-z0-9_.-]{1,79}$/)
    .optional(),
  channel: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,31}$/)
    .optional(),
  team_id: z.uuid().optional(),
  rate: z.number().min(0).max(1),
  daily_max: z.int().min(1).max(10_000),
});
export type SamplingRule = z.infer<typeof rule>;

export const productionSamplingSchema = z.strictObject({
  suite_key: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{1,63}$/)
    .nullable(),
  run_every_hours: z.int().min(1).max(168),
  rules: z.array(rule).max(50),
});
export type ProductionSampling = z.infer<typeof productionSamplingSchema>;

export const PRODUCTION_SAMPLING_DEFAULT: ProductionSampling = {
  suite_key: null,
  run_every_hours: 24,
  rules: [],
};

export const PRODUCTION_SAMPLING_DEFINITION: SettingDefinition = {
  key: PRODUCTION_SAMPLING_KEY,
  valueType: 'json',
  scope: 'tenant',
  sensitivity: 'sensitive',
  requiresRestart: false,
  requiredPermission: 'eval.release.approve',
  defaultValue: PRODUCTION_SAMPLING_DEFAULT,
  labelFa: 'نمونه‌برداری از پاسخ‌های واقعی برای ارزیابی',
};
