// Attribution refresh (T-506): rebuilds a tenant's `mktg.attribution_credit` rows. A won deal's
// person is its lead (through merges) and its contact. Their journey: every lead record naming a
// campaign (form submissions, imports, hand entries; channel = its UTM source) and every
// touchpoint broadcast message sent to the contact (channel = the touchpoint's UTM source, else its
// channel). Short-link clicks are anonymous by design (T-321) and reach the journey only through
// the UTM of the lead they led to. Touches after the win or older than the lookback get nothing.
import type { Access } from '@lavin/authz';
import { isFeatureEnabled, readAttributionSettings } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { wonAtOf, wonDeals, type WonDeal } from '../crm/index.ts';
import {
  ATTRIBUTION_MODELS,
  creditDeal,
  inWindow,
  type AttributionModel,
  type Credit,
  type JourneyTouch,
} from './attribution.ts';
import { FINANCIAL } from './costs.ts';
import { ATTRIBUTION, kept } from './roi-data.ts';

export const ATTRIBUTION_FEATURE = 'feature.marketing.attribution' as const;

interface TouchRow extends JourneyTouch {
  deal_record_id: string;
}

/** The touches of each deal's person, by deal record id. */
async function journeys(pool: Pool, tenantId: string, deals: WonDeal[]) {
  const { rows } = await pool.query<TouchRow>(
    `WITH ${ATTRIBUTION},
     deal AS (
       SELECT d.deal_record_id, coalesce(m.kept_record_id, d.lead_record_id) AS lead_record_id,
              d.contact_record_id
         FROM unnest($2::text[], $3::text[], $4::text[])
              AS d(deal_record_id, lead_record_id, contact_record_id)
         ${kept('d.lead_record_id')})
     SELECT d.deal_record_id, t.campaign_id, t.source AS channel, t.touched_at,
            'lead:' || t.record_id AS key
       FROM deal d JOIN touch t ON t.lead_record_id = d.lead_record_id
     UNION ALL
     SELECT d.deal_record_id, p.campaign_id,
            coalesce(nullif(lower(btrim(p.utm ->> 'source')), ''), p.channel) AS channel,
            br.created_at AS touched_at, 'broadcast:' || br.id AS key
       FROM deal d
       JOIN chnl.broadcast_recipient br
         ON br.tenant_id = $1 AND br.crm_contact_id = d.contact_record_id
        AND br.status = 'requested'
       JOIN chnl.broadcast b ON b.id = br.broadcast_id
       JOIN mktg.touchpoint p ON p.id = b.touchpoint_id`,
    [
      tenantId,
      deals.map((deal) => deal.recordId),
      deals.map((deal) => deal.leadRecordId),
      deals.map((deal) => deal.contactRecordId),
    ],
  );
  const byDeal = new Map<string, JourneyTouch[]>();
  for (const { deal_record_id, ...touch } of rows)
    byDeal.set(deal_record_id, [...(byDeal.get(deal_record_id) ?? []), touch]);
  return byDeal;
}

interface CreditRow extends Credit {
  model: AttributionModel;
  deal_record_id: string;
  won_at: Date;
}

/** Every won deal of the tenant, whatever the caller may see (the table is tenant-wide). */
const systemAccess = (tenantId: string): Access => ({
  tenantId,
  userId: null,
  teamIds: [],
  grants: { [FINANCIAL]: [[]] },
  redactions: {},
});

async function computeCredits(pool: Pool, tenantId: string) {
  const settings = await readAttributionSettings(pool, tenantId);
  const won = await wonDeals(pool, systemAccess(tenantId), FINANCIAL);
  const wonAt = await wonAtOf(
    pool,
    tenantId,
    won.map((deal) => deal.recordId),
  );
  const touches = await journeys(pool, tenantId, won);
  const rows: CreditRow[] = [];
  for (const deal of won) {
    const at = wonAt.get(deal.recordId);
    if (!at) continue;
    const kept = (touches.get(deal.recordId) ?? []).filter((touch) =>
      inWindow(touch, at, settings.lookback_days),
    );
    const amountCents = Math.round(deal.amount * 100);
    for (const model of ATTRIBUTION_MODELS) {
      const input = { model, touches: kept, amountCents, wonAt: at };
      for (const credit of creditDeal({ ...input, halfLifeDays: settings.half_life_days }))
        rows.push({ ...credit, model, deal_record_id: deal.recordId, won_at: at });
    }
  }
  return { settings, deals: won.length, rows };
}

/** Recomputes the tenant's credits and replaces its rows in one transaction. */
export async function refreshAttribution(pool: Pool, tenantId: string, now = new Date()) {
  const { settings, deals, rows } = await computeCredits(pool, tenantId);
  const credited = new Set(rows.map((row) => row.deal_record_id)).size;
  await transaction(pool, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('mktg.attribution:' || $1))", [tenantId]);
    await tx.query('DELETE FROM mktg.attribution_credit WHERE tenant_id = $1', [tenantId]);
    await tx.query(
      `INSERT INTO mktg.attribution_credit
         (tenant_id, model, deal_record_id, campaign_id, channel, credit, share, touches, won_at)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::uuid[], $5::text[], $6::numeric[],
                                $7::numeric[], $8::int[], $9::timestamptz[])`,
      [
        tenantId,
        rows.map((row) => row.model),
        rows.map((row) => row.deal_record_id),
        rows.map((row) => row.campaign_id),
        rows.map((row) => row.channel),
        rows.map((row) => (row.credit / 100).toFixed(2)),
        rows.map((row) => row.share),
        rows.map((row) => row.touches),
        rows.map((row) => row.won_at),
      ],
    );
    await tx.query(
      `INSERT INTO mktg.attribution_refresh
         (tenant_id, refreshed_at, lookback_days, half_life_days, deals, credited_deals)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id) DO UPDATE SET refreshed_at = $2, lookback_days = $3,
         half_life_days = $4, deals = $5, credited_deals = $6`,
      [tenantId, now, settings.lookback_days, settings.half_life_days, deals, credited],
    );
  });
  return { refreshed_at: now, deals, credited_deals: credited };
}

/** The worker's refresh: every tenant with `feature.marketing.attribution` on. */
export async function refreshAllAttribution(pool: Pool, now = new Date()) {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM orgs.tenant ORDER BY id');
  let refreshed = 0;
  for (const tenant of rows) {
    if (!(await isFeatureEnabled(pool, tenant.id, ATTRIBUTION_FEATURE))) continue;
    await refreshAttribution(pool, tenant.id, now);
    refreshed += 1;
  }
  return refreshed;
}
