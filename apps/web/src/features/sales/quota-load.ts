// Server-side reads of the quota page (T-503). The API answers 404 while the tenant's
// `feature.sales.forecast` flag is off; the page then says so instead of an empty list.
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import { loadGroups } from '../crm/group-load.ts';
import { readJson } from '../crm/load.ts';
import type { Quota, QuotaTeam, Territory } from './quota-model.ts';

export interface QuotaPageData {
  quotas: Quota[];
  territories: Territory[];
  teams: QuotaTeam[];
  groups: { id: string; name: string }[];
}

export async function loadQuotaPage(
  session: Session,
  options: { year: number; manage: boolean; groups: boolean },
): Promise<QuotaPageData | 'disabled' | null> {
  const response = await apiFetch(session, `/sales/quotas?year=${options.year}`);
  if (response.status === 404) return 'disabled';
  if (!response.ok) return null;
  const quotas = ((await response.json()) as { items: Quota[] }).items;
  const [territories, teams, groups] = await Promise.all([
    readJson<{ items: Territory[] }>(session, '/sales/territories'),
    options.manage ? readJson<{ items: QuotaTeam[] }>(session, '/sales/quota-teams') : null,
    options.groups ? loadGroups(session) : null,
  ]);
  return {
    quotas,
    territories: territories?.items ?? [],
    teams: teams?.items ?? [],
    groups: (groups ?? []).map((group) => ({ id: group.id, name: group.name })),
  };
}
