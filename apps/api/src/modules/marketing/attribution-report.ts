// The attribution report (T-506): per campaign in the caller's `marketing.analytics.view` scope and
// per channel, the deals (sum of shares) and touches credited under one model, from the last
// refresh of `mktg.attribution_credit`. Credited revenue needs `analytics.financial.view` on the
// campaign and a visible deal amount (as the ROI report). Won deals in the caller's financial scope
// without credit under the model (no touch in the window, or won after the last refresh) form the
// `unattributed` bucket, shown only to callers holding `analytics.financial.view`.
import { hasPermission, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { dealFieldsVisible, wonDeals } from '../crm/index.ts';
import type { AttributionModel } from './attribution.ts';
import { FINANCIAL } from './costs.ts';
import { campaignsOf, type CampaignItem } from './roi-data.ts';

export interface CreditGroup {
  campaign_id: string;
  channel: string;
  revenue: string;
  deals: string;
  touches: number;
}

interface RefreshRow {
  refreshed_at: Date;
  lookback_days: number;
  half_life_days: number;
}

async function creditGroups(pool: Pool, access: Access, model: AttributionModel, ids: string[]) {
  const { rows } = await pool.query<CreditGroup>(
    `SELECT campaign_id, channel, sum(credit)::text AS revenue, sum(share)::text AS deals,
            sum(touches)::int AS touches
       FROM mktg.attribution_credit
      WHERE tenant_id = $1 AND model = $2 AND campaign_id = ANY ($3::uuid[])
      GROUP BY campaign_id, channel ORDER BY campaign_id, channel`,
    [access.tenantId, model, ids],
  );
  return rows;
}

/** Record ids of the deals holding any credit under the model. */
export async function creditedDeals(pool: Pool, tenantId: string, model: AttributionModel) {
  const { rows } = await pool.query<{ deal_record_id: string }>(
    `SELECT DISTINCT deal_record_id FROM mktg.attribution_credit
      WHERE tenant_id = $1 AND model = $2`,
    [tenantId, model],
  );
  return new Set(rows.map((row) => row.deal_record_id));
}

/** Credits of the given deals under one model, summed per campaign (sales dashboard, T-507). */
export async function creditsByCampaign(
  pool: Pool,
  input: { tenantId: string; model: AttributionModel; dealRecordIds: string[] },
) {
  const { rows } = await pool.query<{ campaign_id: string; revenue: string; deals: string }>(
    `SELECT campaign_id, sum(credit)::text AS revenue, sum(share)::text AS deals
       FROM mktg.attribution_credit
      WHERE tenant_id = $1 AND model = $2 AND deal_record_id = ANY ($3::text[])
      GROUP BY campaign_id ORDER BY sum(credit) DESC, campaign_id`,
    [input.tenantId, input.model, input.dealRecordIds],
  );
  return rows.map((row) => ({
    campaign_id: row.campaign_id,
    revenue: round(Number(row.revenue), 2),
    deals: round(Number(row.deals), 2),
  }));
}

export async function lastRefresh(pool: Pool, tenantId: string) {
  const { rows } = await pool.query<RefreshRow>(
    `SELECT refreshed_at, lookback_days, half_life_days FROM mktg.attribution_refresh
      WHERE tenant_id = $1`,
    [tenantId],
  );
  return rows[0] ?? null;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

function campaignRow(campaign: CampaignItem, groups: CreditGroup[], money: boolean) {
  const channels = groups.map((group) => ({
    channel: group.channel,
    deals: round(Number(group.deals), 2),
    touches: group.touches,
    ...(money ? { revenue: round(Number(group.revenue), 2) } : {}),
  }));
  const sum = (pick: (group: CreditGroup) => number) =>
    groups.reduce((total, group) => total + pick(group), 0);
  return {
    campaign_id: campaign.id,
    name: campaign.name,
    currency: campaign.currency,
    deals: round(
      sum((group) => Number(group.deals)),
      2,
    ),
    touches: sum((group) => group.touches),
    ...(money
      ? {
          revenue: round(
            sum((group) => Number(group.revenue)),
            2,
          ),
        }
      : {}),
    channels,
  };
}

async function unattributed(pool: Pool, access: Access, model: AttributionModel, money: boolean) {
  const credited = await creditedDeals(pool, access.tenantId, model);
  const deals = (await wonDeals(pool, access, FINANCIAL)).filter(
    (deal) => deal.inScope && !credited.has(deal.recordId),
  );
  const revenue = deals.reduce((total, deal) => total + deal.amount, 0);
  return { deals: deals.length, ...(money ? { revenue: round(revenue, 2) } : {}) };
}

export async function attributionReport(
  pool: Pool,
  access: Access,
  query: { model: AttributionModel; campaignId: string | null },
) {
  const campaigns = await campaignsOf(pool, access, query.campaignId);
  const ids = campaigns.map((campaign) => campaign.id);
  const groups = await creditGroups(pool, access, query.model, ids);
  const amountVisible = dealFieldsVisible(access).amount;
  const refresh = await lastRefresh(pool, access.tenantId);
  const financial = hasPermission(access, FINANCIAL);
  return {
    model: query.model,
    refreshed_at: refresh?.refreshed_at.toISOString() ?? null,
    lookback_days: refresh?.lookback_days ?? null,
    half_life_days: refresh?.half_life_days ?? null,
    campaigns: campaigns.map((campaign) =>
      campaignRow(
        campaign,
        groups.filter((group) => group.campaign_id === campaign.id),
        campaign.financial && amountVisible,
      ),
    ),
    ...(financial
      ? { unattributed: await unattributed(pool, access, query.model, amountVisible) }
      : {}),
  };
}
