// Why a lead has its score (T-540, SALE-004): the base and the rules of the active
// `crm.lead_scoring` version that match the lead's source and status. Users who may read the lead
// see the reasons; the rules themselves stay an admin setting.
import { activeVersion, LEAD_SCORING_KEY, leadScoringSchema } from '@lavin/settings';
import type { Pool } from 'pg';
import type { Lead } from './schema.ts';

export interface ScoreExplanation {
  score_base: number | null;
  score_reasons: { field: 'source' | 'status'; equals: string; points: number }[];
}

export async function scoreReasons(
  pool: Pool,
  tenantId: string,
  lead: Pick<Lead, 'source' | 'status'>,
): Promise<ScoreExplanation> {
  const active = await activeVersion(pool, {
    tenant: tenantId,
    key: LEAD_SCORING_KEY,
    environment: 'prod',
  });
  const parsed = leadScoringSchema.safeParse(active?.value);
  if (!parsed.success) return { score_base: null, score_reasons: [] };
  const matching = parsed.data.rules.filter((rule) => lead[rule.field] === rule.equals);
  return {
    score_base: parsed.data.base,
    score_reasons: matching.map(({ field, equals, points }) => ({ field, equals, points })),
  };
}
