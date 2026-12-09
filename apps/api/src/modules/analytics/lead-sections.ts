// Lead figures of the dashboard (T-330) from the `sale.lead_daily` view (T-328, refreshed by the
// worker): leads counted per status, channel, campaign and owner within the filters and the
// caller's dashboard scope (unit/team/owner of each row), then folded into the KPI tiles, the
// status funnel, lead sources, campaign performance and leads per agent.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import type { Filters } from './filters.ts';
import { DASHBOARD } from './options.ts';

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'converted', 'disqualified'];

export interface LeadGroup {
  status: string;
  channel: string;
  campaign_id: string | null;
  owner_user_id: string | null;
  leads: number;
}

/** `day` of a row is the tenant-local day; the period's days are those of `from` and `to - 1 ms`. */
export const DAY_FILTER = `d.day >= ($2::timestamptz AT TIME ZONE $4)::date
   AND d.day <= (($3::timestamptz - interval '1 millisecond') AT TIME ZONE $4)::date`;

export const leadDailyScope = (access: Access, firstParameter: number) =>
  scopeFilter(access, DASHBOARD, {
    columns: {
      tenant: 'd.tenant_id',
      businessUnit: 'd.business_unit_id',
      team: 'd.team_id',
      owner: 'd.owner_user_id',
    },
    firstParameter,
  });

export async function leadGroups(pool: Pool, access: Access, filters: Filters) {
  const scope = leadDailyScope(access, 8);
  const { rows } = await pool.query<LeadGroup>(
    `SELECT d.status, d.channel, d.campaign_id, d.owner_user_id, sum(d.leads)::int AS leads
       FROM sale.lead_daily d
      WHERE d.tenant_id = $1 AND ${DAY_FILTER}
        AND ($5::text IS NULL OR d.channel = $5)
        AND ($6::uuid IS NULL OR d.campaign_id = $6)
        AND ($7::uuid IS NULL OR d.team_id = $7)
        AND ${scope.text}
      GROUP BY 1, 2, 3, 4`,
    [
      access.tenantId,
      filters.from,
      filters.to,
      filters.timeZone,
      filters.channel,
      filters.campaignId,
      filters.teamId,
      ...scope.values,
    ],
  );
  return rows;
}

const sumBy = (groups: LeadGroup[], key: (group: LeadGroup) => string | null) => {
  const sums = new Map<string, { leads: number; converted: number }>();
  for (const group of groups) {
    const value = key(group);
    if (value === null) continue;
    const sum = sums.get(value) ?? { leads: 0, converted: 0 };
    sum.leads += group.leads;
    if (group.status === 'converted') sum.converted += group.leads;
    sums.set(value, sum);
  }
  return sums;
};

const byLeads = <T extends { leads: number }>(items: T[]) =>
  items.sort((a, b) => b.leads - a.leads);

export function leadSections(groups: LeadGroup[], campaignNames: Map<string, string>) {
  const total = groups.reduce((sum, group) => sum + group.leads, 0);
  const statuses = sumBy(groups, (group) => group.status);
  const converted = statuses.get('converted')?.leads ?? 0;
  const known = [
    ...LEAD_STATUSES,
    ...[...statuses.keys()].filter((s) => !LEAD_STATUSES.includes(s)),
  ];
  return {
    leads: total,
    converted,
    funnel: known.map((status) => ({ status, leads: statuses.get(status)?.leads ?? 0 })),
    sources: byLeads(
      [...sumBy(groups, (group) => group.channel)].map(([channel, sum]) => ({ channel, ...sum })),
    ),
    campaigns: byLeads(
      [...sumBy(groups, (group) => group.campaign_id)].map(([id, sum]) => ({
        campaign_id: id,
        name: campaignNames.get(id) ?? null,
        ...sum,
      })),
    ),
    owners: sumBy(groups, (group) => group.owner_user_id),
  };
}
