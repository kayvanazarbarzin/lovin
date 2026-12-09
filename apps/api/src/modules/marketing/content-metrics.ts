// Content performance with provenance (T-327, PRD CNT-013, AT-15), collected by the worker for
// every target published in the last 90 days and stored per metric in `mktg.content_metric`:
// clicks = human clicks on the short links of the target's touchpoint (`short_link`); leads and
// conversions = live / converted leads of its campaign whose UTM matches the touchpoint's (`crm`,
// the lead projection); impressions = the channel's own statistics, which no connector offers yet.
// A metric without a source is stored as unknown with the reason — never as 0.
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { publishedTargets, type PublishedTarget } from '../content/index.ts';
import { campaignLeadCounts } from '../crm/index.ts';

export const METRICS = ['impressions', 'clicks', 'leads', 'conversions'] as const;
export type Metric = (typeof METRICS)[number];
type Measure = { value: number; source: 'short_link' | 'crm' } | { reason: string };
const WINDOW_MS = 90 * 86_400_000;
const NO_STATISTICS = { reason: 'channel_statistics_unavailable' };

export interface MetricsDeps {
  pool: Pool;
  tenantId: string;
  now?: () => Date;
}

async function clicksOf(pool: Pool, touchpointId: string | null): Promise<Measure> {
  if (!touchpointId) return { reason: 'no_short_link' };
  const { rows } = await pool.query<{ links: string; clicks: string }>(
    `SELECT count(DISTINCT s.id) AS links, count(c.short_link_id) FILTER (WHERE NOT c.is_bot) AS clicks
       FROM mktg.short_link s LEFT JOIN mktg.link_click c ON c.short_link_id = s.id
      WHERE s.touchpoint_id = $1`,
    [touchpointId],
  );
  if (Number(rows[0]?.links ?? 0) === 0) return { reason: 'no_short_link' };
  return { value: Number(rows[0]?.clicks ?? 0), source: 'short_link' };
}

/** The touchpoint's campaign and UTM, else the draft's campaign without a UTM filter. */
async function campaignOf(pool: Pool, target: PublishedTarget) {
  if (target.touchpoint_id) {
    const { rows } = await pool.query<{ campaign_id: string; utm: Record<string, string> }>(
      'SELECT campaign_id, utm FROM mktg.touchpoint WHERE id = $1',
      [target.touchpoint_id],
    );
    if (rows[0]) return { campaignId: rows[0].campaign_id, utm: rows[0].utm };
  }
  return target.draft_campaign_id ? { campaignId: target.draft_campaign_id, utm: {} } : null;
}

async function measure(pool: Pool, tenantId: string, target: PublishedTarget) {
  const campaign = await campaignOf(pool, target);
  const counts = campaign ? await campaignLeadCounts(pool, { tenantId, ...campaign }) : null;
  const crm = (value: number | undefined): Measure =>
    value === undefined ? { reason: 'no_campaign' } : { value, source: 'crm' };
  const measures: Record<Metric, Measure> = {
    impressions: NO_STATISTICS,
    clicks: await clicksOf(pool, target.touchpoint_id),
    leads: crm(counts?.leads),
    conversions: crm(counts?.converted),
  };
  return measures;
}

async function store(
  pool: Pool,
  input: { tenantId: string; target: PublishedTarget; measures: Record<Metric, Measure>; at: Date },
) {
  const { target } = input;
  await transaction(pool, async (tx) => {
    for (const metric of METRICS) {
      const measured = input.measures[metric];
      const known = 'value' in measured;
      await tx.query(
        `INSERT INTO mktg.content_metric (tenant_id, business_unit_id, publication_id, draft_id,
           account_id, chat_id, published_at, metric, value, source, reason, fetched_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (publication_id, metric) DO UPDATE SET value = EXCLUDED.value,
           source = EXCLUDED.source, reason = EXCLUDED.reason, fetched_at = EXCLUDED.fetched_at,
           published_at = EXCLUDED.published_at`,
        [
          input.tenantId,
          target.business_unit_id,
          target.id,
          target.draft_id,
          target.account_id,
          target.chat_id,
          target.published_at,
          metric,
          known ? measured.value : null,
          known ? measured.source : null,
          known ? null : measured.reason,
          input.at,
        ],
      );
    }
  });
}

/** One pass over the published targets; returns false (nothing left for an immediate rerun). */
export async function collectContentMetrics(deps: MetricsDeps): Promise<boolean> {
  const at = deps.now?.() ?? new Date();
  const since = new Date(at.getTime() - WINDOW_MS);
  const targets = await publishedTargets(deps.pool, { tenantId: deps.tenantId, since });
  for (const target of targets) {
    const measures = await measure(deps.pool, deps.tenantId, target);
    await store(deps.pool, { tenantId: deps.tenantId, target, measures, at });
  }
  return false;
}
