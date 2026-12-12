// The sales and marketing dashboard (T-330, PRD MKT-012, SALE-009): KPI tiles, lead status funnel,
// lead sources, campaign performance, stage velocity, win/loss reasons, agent activity and overdue
// work, each computed within the caller's `analytics.dashboard.view` scope, so a team manager sees
// only their team's totals. No customer's personal data appears here; drilldowns carry it only
// with `crm.lead.export` (drilldown.ts). Revenue by campaign comes from the attribution credits
// (T-507, campaign-revenue.ts) under the requested model.
import type { Access } from '@lavin/authz';
import { activeVersion, labelIn, PIPELINES_KEY, pipelinesSchema } from '@lavin/settings';
import type { Pool } from 'pg';
import { visibleCampaignNames, type AttributionModel } from '../marketing/index.ts';
import { userLocale } from '../orgs/index.ts';
import { campaignRevenue } from './campaign-revenue.ts';
import { displayNames, filterChoices } from './choices.ts';
import { dealRows, dealSections, outcomesOf } from './deal-sections.ts';
import { filterView, type Filters } from './filters.ts';
import { leadGroups, leadSections } from './lead-sections.ts';
import { overdueTasks } from './task-sections.ts';
import { stageVelocity, type StageStay } from './velocity.ts';

const ratio = (part: number, whole: number) =>
  whole ? Math.round((part / whole) * 10_000) / 10_000 : null;

/** Stage names in the user's language and the published stage order. */
async function namedStays(pool: Pool, access: Access, stays: StageStay[]) {
  const ref = { key: PIPELINES_KEY, tenant: access.tenantId, environment: 'prod' as const };
  const row = await activeVersion(pool, ref);
  const pipelines = row ? pipelinesSchema.parse(row.value).pipelines : [];
  const locale = await userLocale(pool, access);
  const place = (stay: StageStay) => {
    const stages = pipelines.find((item) => item.key === stay.pipeline_key)?.stages ?? [];
    const index = stages.findIndex((stage) => stage.id === stay.stage);
    return { index: index < 0 ? stages.length : index, stage: stages[index] };
  };
  return stays
    .map((stay) => ({ stay, ...place(stay) }))
    .sort((a, b) => a.stay.pipeline_key.localeCompare(b.stay.pipeline_key) || a.index - b.index)
    .map(({ stay, stage }) => ({
      ...stay,
      name: stage ? labelIn(stage.name, locale) : stay.stage,
    }));
}

type Counts = { leads: number; converted: number; open: number; won: number; overdue: number };

async function agents(
  pool: Pool,
  access: Access,
  input: {
    leads: Map<string, { leads: number; converted: number }>;
    deals: Map<string, Record<string, number>>;
    overdue: { assignee_id: string | null; overdue: number }[];
  },
) {
  const rows = new Map<string, Counts>();
  const row = (id: string) => {
    const found = rows.get(id) ?? { leads: 0, converted: 0, open: 0, won: 0, overdue: 0 };
    rows.set(id, found);
    return found;
  };
  for (const [id, sum] of input.leads) Object.assign(row(id), sum);
  for (const [id, deals] of input.deals)
    Object.assign(row(id), { open: deals['open'] ?? 0, won: deals['won'] ?? 0 });
  for (const item of input.overdue)
    if (item.assignee_id) row(item.assignee_id).overdue = item.overdue;
  const names = await displayNames(pool, access.tenantId, [...rows.keys()]);
  return [...rows]
    .map(([id, counts]) => ({
      user_id: id,
      name: names.get(id) ?? null,
      leads: counts.leads,
      converted: counts.converted,
      open_deals: counts.open,
      won_deals: counts.won,
      overdue_tasks: counts.overdue,
    }))
    .sort(
      (a, b) =>
        b.leads - a.leads || b.won_deals - a.won_deals || a.user_id.localeCompare(b.user_id),
    );
}

async function leadParts(pool: Pool, access: Access, filters: Filters) {
  const groups = await leadGroups(pool, access, filters);
  const ids = [
    ...new Set(groups.flatMap((group) => (group.campaign_id ? [group.campaign_id] : []))),
  ];
  return leadSections(groups, await visibleCampaignNames(pool, access, ids));
}

async function dealParts(pool: Pool, access: Access, input: Filters & { model: AttributionModel }) {
  const rows = await dealRows(pool, access, input);
  const outcomes = await outcomesOf(pool, access.tenantId, rows);
  return {
    deals: dealSections(access, rows, outcomes),
    revenue: await campaignRevenue(pool, access, { model: input.model, rows, outcomes }),
  };
}

export async function dashboard(
  pool: Pool,
  access: Access,
  filters: Filters,
  model: AttributionModel = 'first_touch',
) {
  const leads = await leadParts(pool, access, filters);
  const { deals, revenue } = await dealParts(pool, access, { ...filters, model });
  const overdue = await overdueTasks(pool, access, filters);
  return {
    filters: filterView(filters),
    kpis: {
      leads: leads.leads,
      converted: leads.converted,
      conversion_rate: ratio(leads.converted, leads.leads),
      open_deals: deals.counts.open,
      won_deals: deals.counts.won,
      lost_deals: deals.counts.lost,
      win_rate: deals.winRate,
      ...(deals.wonAmount === undefined ? {} : { won_amount: deals.wonAmount }),
      overdue_tasks: overdue.reduce((sum, item) => sum + item.overdue, 0),
    },
    funnel: leads.funnel,
    sources: leads.sources,
    campaigns: leads.campaigns,
    ...(revenue ? { campaign_revenue: revenue } : {}),
    stage_velocity: await namedStays(pool, access, await stageVelocity(pool, access, filters)),
    win_loss: {
      won: deals.counts.won,
      lost: deals.counts.lost,
      win_rate: deals.winRate,
      ...(deals.lostReasons ? { reasons: deals.lostReasons } : {}),
    },
    agents: await agents(pool, access, { leads: leads.owners, deals: deals.owners, overdue }),
    options: await filterChoices(pool, access),
  };
}
