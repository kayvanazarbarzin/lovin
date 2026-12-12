// Quality drift check (T-525, PRD EVL-008; with `feature.eval.production`): per cohort (channel and
// purpose) the mean score (0–1) of the production samples judged in the last `window_days` is
// compared with the `baseline_days` before them. When both windows hold at least `min_samples`
// judged samples and the mean fell by `threshold` or more, the cohort drifts and the alert fires.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const QUALITY_DRIFT_KEY = 'eval.quality_drift';

export const qualityDriftSchema = z.strictObject({
  threshold: z.number().min(0.01).max(1),
  window_days: z.int().min(1).max(30),
  baseline_days: z.int().min(1).max(180),
  min_samples: z.int().min(1).max(1000),
});
export type QualityDrift = z.infer<typeof qualityDriftSchema>;

export const QUALITY_DRIFT_DEFAULT: QualityDrift = {
  threshold: 0.1,
  window_days: 7,
  baseline_days: 28,
  min_samples: 20,
};

export const QUALITY_DRIFT_DEFINITION: SettingDefinition = {
  key: QUALITY_DRIFT_KEY,
  valueType: 'json',
  scope: 'tenant',
  sensitivity: 'sensitive',
  requiresRestart: false,
  requiredPermission: 'eval.release.approve',
  defaultValue: QUALITY_DRIFT_DEFAULT,
  labelFa: 'هشدار افت کیفیت پاسخ‌های واقعی',
};
