// AI quality and usage metrics (T-525, PRD EVL-008), exported by apps/worker over OTLP and read by
// the rule LavinEvalQualityDrift and the Perses dashboard. Sampled each time the metric reader
// collects and only while `feature.eval.production` is on: per channel and purpose the drop of the
// recent mean score below its baseline (cohorts with enough judged samples), the tenant's drift
// threshold, and the tokens of the last 24 hours. Labels are bounded: channel and prompt key.
import { observeGauges, type GaugeSamples } from '@lavin/observability';
import { isFeatureEnabled, readQualityDrift } from '@lavin/settings';
import type { Pool } from 'pg';
import { tokensLastDay } from './modules/ai/index.ts';
import { PRODUCTION_FEATURE, tenantDrift } from './modules/eval/index.ts';

export interface QualityMetricsDeps {
  pool: Pool;
  tenantId: string;
}

const GAUGES = {
  'lavin.eval.quality_drop': {
    description: 'Recent mean answer score below its baseline, per channel and purpose (0–1)',
  },
  'lavin.eval.drift_threshold': { description: 'Drop at which a cohort counts as drifting' },
  'lavin.ai.tokens_24h': { description: 'Model tokens of the last 24 hours' },
};

const label = (value: string | null, none: string) => value ?? none;

export async function sampleQuality(deps: QualityMetricsDeps): Promise<GaugeSamples> {
  if (!(await isFeatureEnabled(deps.pool, deps.tenantId, PRODUCTION_FEATURE))) return {};
  const policy = await readQualityDrift(deps.pool, deps.tenantId);
  const drift = await tenantDrift(deps.pool, { tenantId: deps.tenantId, policy });
  const tokens = await tokensLastDay(deps.pool, deps.tenantId);
  return {
    'lavin.eval.quality_drop': drift.flatMap((row) =>
      row.drop === null
        ? []
        : [
            {
              value: row.drop,
              labels: { channel: row.channel, purpose: label(row.purpose, 'none') },
            },
          ],
    ),
    'lavin.eval.drift_threshold': [{ value: policy.threshold, labels: {} }],
    'lavin.ai.tokens_24h': tokens.flatMap((row) => {
      const labels = {
        purpose: label(row.purpose, 'none'),
        channel: label(row.channel, 'internal'),
      };
      return [
        { value: row.input_tokens, labels: { ...labels, direction: 'input' } },
        { value: row.output_tokens, labels: { ...labels, direction: 'output' } },
      ];
    }),
  };
}

export function startQualityMetrics(deps: QualityMetricsDeps) {
  return observeGauges(GAUGES, () => sampleQuality(deps));
}
