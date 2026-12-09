// What the dashboard filters can offer the caller (T-330): channels and campaigns that have leads
// in the caller's dashboard scope (campaigns only when the caller may see the campaign), and teams
// the caller's dashboard scope covers. Names of people on the agent table come from profiles.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { visibleCampaignNames } from '../marketing/index.ts';
import { leadDailyScope } from './lead-sections.ts';
import { DASHBOARD } from './options.ts';

async function channelsAndCampaigns(pool: Pool, access: Access) {
  const scope = leadDailyScope(access, 2);
  const { rows } = await pool.query<{ channel: string; campaign_id: string | null }>(
    `SELECT DISTINCT d.channel, d.campaign_id FROM sale.lead_daily d
      WHERE d.tenant_id = $1 AND ${scope.text}`,
    [access.tenantId, ...scope.values],
  );
  const channels = [...new Set(rows.map((row) => row.channel))].sort().slice(0, 100);
  const ids = [...new Set(rows.flatMap((row) => (row.campaign_id ? [row.campaign_id] : [])))];
  const names = await visibleCampaignNames(pool, access, ids);
  const campaigns = [...names]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fa'));
  return { channels, campaigns };
}

async function teams(pool: Pool, access: Access) {
  const scope = scopeFilter(access, DASHBOARD, {
    columns: { tenant: 't.tenant_id', businessUnit: 't.business_unit_id', team: 't.id' },
    firstParameter: 1,
  });
  const { rows } = await pool.query<{ id: string; name: string }>(
    `SELECT t.id, t.name FROM orgs.team t WHERE ${scope.text} ORDER BY t.name, t.id LIMIT 200`,
    scope.values,
  );
  return rows;
}

export async function filterChoices(pool: Pool, access: Access) {
  return { ...(await channelsAndCampaigns(pool, access)), teams: await teams(pool, access) };
}

export async function displayNames(pool: Pool, tenantId: string, ids: string[]) {
  const { rows } = await pool.query<{ id: string; display_name: string | null }>(
    'SELECT id, display_name FROM orgs.user_profile WHERE tenant_id = $1 AND id = ANY ($2::uuid[])',
    [tenantId, ids],
  );
  return new Map(rows.map((row) => [row.id, row.display_name]));
}
