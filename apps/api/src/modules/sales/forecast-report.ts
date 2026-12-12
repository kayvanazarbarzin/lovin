// The forecast report and its deal drilldown (T-504). Figures count the deals in the caller's
// `sales.quota.view` scope; the drilldown lists deals in the caller's `crm.deal.view` scope. A row
// is an owner with counted deals or with a visible quota of exactly that period; attainment needs
// the quota. A field policy that hides deal amounts hides every amount (and attainment).
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { dealFieldsVisible } from '../crm/index.ts';
import {
  attainment,
  counts,
  dealsByOwner,
  figuresOf,
  periodWindow,
  type ForecastDeal,
  type Window,
} from './forecast.ts';
import { forecastDeals } from './forecast-deals.ts';
import type { ForecastQuery, ForecastRow } from './forecast-schema.ts';
import type { OwnerType, QuotaRow } from './quota-schema.ts';
import { QUOTA_SCOPE, quotaSelect, tenantTimeZone, VIEW } from './quota-store.ts';

export const DEAL_SCOPE = {
  tenant: 'd.tenant_id',
  team: 'd.team_id',
  businessUnit: 't.business_unit_id',
  assignee: 'd.owner_user_id',
  owner: 'd.owner_user_id',
};
const DRILLDOWN_LIMIT = 200;

async function periodQuotas(pool: Pool, access: Access, query: ForecastQuery) {
  const scope = scopeFilter(access, VIEW, { columns: QUOTA_SCOPE, firstParameter: 6 });
  const { rows } = await pool.query<QuotaRow>(
    `${quotaSelect()}
      WHERE q.tenant_id = $1 AND q.owner_type = $2 AND q.period_kind = $3
        AND q.period_year = $4 AND q.period_number = $5 AND q.deleted_at IS NULL AND ${scope.text}`,
    [access.tenantId, query.by, query.kind, query.year, query.number, ...scope.values],
  );
  return new Map(rows.map((row) => [row.owner_id, row]));
}

async function ownerNames(pool: Pool, ownerType: OwnerType, ids: string[]) {
  const { rows } = await pool.query<{ id: string; name: string | null }>(
    `SELECT o.id, CASE $1::text
       WHEN 'user' THEN (SELECT u.display_name FROM orgs.user_profile u WHERE u.id = o.id)
       WHEN 'team' THEN (SELECT x.name FROM orgs.team x WHERE x.id = o.id)
       WHEN 'territory' THEN (SELECT y.name FROM sale.territory y WHERE y.id = o.id)
       ELSE (SELECT g.name FROM sale.customer_group g WHERE g.id = o.id) END AS name
       FROM unnest($2::uuid[]) AS o(id)`,
    [ownerType, ids],
  );
  return new Map(rows.map((row) => [row.id, row.name]));
}

interface RowInput {
  id: string;
  name: string | null;
  deals: ForecastDeal[];
  quota: QuotaRow | undefined;
  amounts: boolean;
}

function reportRow(ownerType: OwnerType, input: RowInput): ForecastRow {
  const figures = figuresOf(input.deals);
  const target = input.quota ? Number(input.quota.target_amount) : null;
  const shown = (value: number) => (input.amounts ? value : null);
  return {
    owner_type: ownerType,
    owner_id: input.id,
    owner_name: input.name,
    quota: input.quota
      ? { id: input.quota.id, target_amount: Number(target), currency: input.quota.currency }
      : null,
    deals: input.deals.length,
    closed_won: shown(figures.closed_won),
    weighted: shown(figures.weighted),
    commit: shown(figures.commit),
    best_case: shown(figures.best_case),
    pipeline: shown(figures.pipeline),
    attainment: input.amounts && target ? attainment(figures.closed_won, target) : null,
  };
}

async function windowOf(pool: Pool, access: Access, query: ForecastQuery, now: Date) {
  return periodWindow(query, await tenantTimeZone(pool, access.tenantId), now);
}

export async function forecastReport(pool: Pool, access: Access, query: ForecastQuery) {
  const window = await windowOf(pool, access, query, new Date());
  const filter = scopeFilter(access, VIEW, { columns: DEAL_SCOPE, firstParameter: 2 });
  const deals = await forecastDeals(pool, {
    tenantId: access.tenantId,
    ownerType: query.by,
    filter,
  });
  const byOwner = dealsByOwner(deals, window);
  const quotas = await periodQuotas(pool, access, query);
  const ids = [...new Set([...byOwner.keys(), ...quotas.keys()])];
  const names = await ownerNames(pool, query.by, ids);
  const amounts = dealFieldsVisible(access).amount;
  const items = ids
    .map((id) =>
      reportRow(query.by, {
        id,
        name: names.get(id) ?? null,
        deals: byOwner.get(id) ?? [],
        quota: quotas.get(id),
        amounts,
      }),
    )
    .sort(
      (a, b) =>
        (a.owner_name ?? '').localeCompare(b.owner_name ?? '', 'fa') ||
        (a.owner_id < b.owner_id ? -1 : 1),
    );
  return { window, items };
}

function drilldownItem(access: Access, deal: ForecastDeal, amounts: boolean) {
  const open = deal.status === 'open';
  return {
    id: recordAggregateId(access.tenantId, 'deal', deal.recordId),
    title: deal.title,
    owner_id: deal.ownerId,
    team_id: deal.teamId,
    status: deal.status,
    category: open && deal.category !== 'omitted' ? deal.category : null,
    expected_close: deal.closesOn,
    probability: deal.probability,
    amount: amounts ? deal.amount : null,
    weighted: amounts && open ? Math.round(deal.amount * deal.probability) / 100 : null,
  };
}

export async function forecastDrilldown(
  pool: Pool,
  access: Access,
  query: Omit<ForecastQuery, 'by'> & { owner_type: OwnerType; owner_id: string },
) {
  const window: Window = await windowOf(
    pool,
    access,
    { ...query, by: query.owner_type },
    new Date(),
  );
  const filter = scopeFilter(access, 'crm.deal.view', { columns: DEAL_SCOPE, firstParameter: 2 });
  const deals = await forecastDeals(pool, {
    tenantId: access.tenantId,
    ownerType: query.owner_type,
    filter,
  });
  const amounts = dealFieldsVisible(access).amount;
  return deals
    .filter((deal) => deal.owners.includes(query.owner_id) && counts(deal, window))
    .sort((a, b) => b.amount - a.amount || (a.recordId < b.recordId ? -1 : 1))
    .slice(0, DRILLDOWN_LIMIT)
    .map((deal) => drilldownItem(access, deal, amounts));
}
