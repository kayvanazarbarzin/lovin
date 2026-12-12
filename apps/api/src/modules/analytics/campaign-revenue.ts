// Revenue by campaign on the sales dashboard (T-507, from the T-506 attribution credits): the won
// deals of the dashboard period (created in it, in the caller's dashboard and financial scope,
// optionally of one team) credited to campaigns under the chosen model. Shown only while
// `feature.marketing.attribution` is on and to callers who may see deal amounts; a campaign the
// caller may not see keeps its figure without its name.
import { hasPermission, type Access } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import type { Pool } from 'pg';
import { dealFieldsVisible } from '../crm/index.ts';
import {
  ATTRIBUTION_FEATURE,
  creditsByCampaign,
  lastRefresh,
  visibleCampaignNames,
  type AttributionModel,
} from '../marketing/index.ts';
import type { DealRow, Outcome } from './deal-sections.ts';
import { FINANCIAL } from './options.ts';

export async function campaignRevenue(
  pool: Pool,
  access: Access,
  input: { model: AttributionModel; rows: DealRow[]; outcomes: Outcome[] },
) {
  if (!(hasPermission(access, FINANCIAL) && dealFieldsVisible(access).amount)) return undefined;
  if (!(await isFeatureEnabled(pool, access.tenantId, ATTRIBUTION_FEATURE))) return undefined;
  const won = input.rows.filter((row, index) => row.financial && input.outcomes[index] === 'won');
  const credits = await creditsByCampaign(pool, {
    tenantId: access.tenantId,
    model: input.model,
    dealRecordIds: won.map((row) => row.record_id),
  });
  const names = await visibleCampaignNames(
    pool,
    access,
    credits.map((item) => item.campaign_id),
  );
  const refresh = await lastRefresh(pool, access.tenantId);
  return {
    model: input.model,
    refreshed_at: refresh?.refreshed_at.toISOString() ?? null,
    items: credits.map((item) => ({ ...item, name: names.get(item.campaign_id) ?? null })),
  };
}
