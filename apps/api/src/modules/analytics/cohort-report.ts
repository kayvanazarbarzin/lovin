// The lead cohort report (T-507, behind `feature.sales.forecast`): cohorts of the leads created in
// the period (default the last 365 days) in the caller's dashboard scope, optionally of one team
// and one territory; revenue only with `analytics.financial.view` and visible deal amounts. The
// drilldown lists one cohort month's leads (optionally one offset) with the lead drilldown's
// personal-data rules, at most 200.
import { hasPermission, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { dealFieldsVisible } from '../crm/index.ts';
import { filterChoices } from './choices.ts';
import { buildCohorts, placeLead, type CohortLead } from './cohort.ts';
import {
  cohortLeads,
  leadWins,
  territoryLeads,
  territoryNames,
  type CohortFilter,
} from './cohort-data.ts';
import { DRILLDOWN_LIMIT, leadItem, leadRowsOf } from './drilldown.ts';
import { FINANCIAL } from './options.ts';

export interface CohortQuery extends CohortFilter {
  timeZone: string;
}

async function cohortInput(pool: Pool, access: Access, query: CohortQuery) {
  const leads = await cohortLeads(pool, access, query);
  const { wins, dealLeads } = await leadWins(pool, access);
  const territory = query.territoryId
    ? await territoryLeads(pool, access, { territoryId: query.territoryId, dealLeads })
    : null;
  const kept = territory ? leads.filter((lead) => territory.has(lead.recordId)) : leads;
  const money = hasPermission(access, FINANCIAL) && dealFieldsVisible(access).amount;
  return { leads: kept, wins, money };
}

export async function cohortReport(pool: Pool, access: Access, query: CohortQuery) {
  const input = await cohortInput(pool, access, query);
  const { teams } = await filterChoices(pool, access);
  return {
    from: query.from.toISOString(),
    to: query.to.toISOString(),
    team_id: query.teamId,
    territory_id: query.territoryId,
    rows: buildCohorts({ ...input, timeZone: query.timeZone }),
    options: { teams, territories: await territoryNames(pool, access.tenantId) },
  };
}

export async function cohortDrilldown(
  pool: Pool,
  access: Access,
  query: CohortQuery & { month: string; offset: number | null },
) {
  const input = await cohortInput(pool, access, query);
  const placed = input.leads
    .map((lead: CohortLead) => ({
      lead,
      ...placeLead(lead, input.wins.get(lead.recordId) ?? [], query.timeZone),
    }))
    .filter((item) => item.month === query.month)
    .filter((item) => query.offset === null || item.offset === query.offset);
  const offsets = new Map(placed.map((item) => [item.lead.recordId, item.offset]));
  const rows = await leadRowsOf(pool, access, [...offsets.keys()]);
  return {
    items: rows.slice(0, DRILLDOWN_LIMIT).map((row) => ({
      ...leadItem(access, row),
      offset: offsets.get(row.record_id) ?? null,
    })),
    truncated: rows.length > DRILLDOWN_LIMIT,
  };
}
