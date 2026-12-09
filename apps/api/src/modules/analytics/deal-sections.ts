// Deal figures of the dashboard (T-330, SALE-009): deals created in the period (optionally of one
// team) inside the caller's dashboard scope, classified open/won/lost by their pinned pipeline
// stage. The won amount sums only deals in the caller's financial scope and is shown only with
// `analytics.financial.view` and a visible deal amount; loss reasons honour the field policy.
import { hasPermission, scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { dealFieldsVisible, dealStageResolver } from '../crm/index.ts';
import type { Filters } from './filters.ts';
import { DASHBOARD, FINANCIAL } from './options.ts';

export type Outcome = 'open' | 'won' | 'lost';

export interface DealRow {
  record_id: string;
  title: string | null;
  pipeline_key: string;
  pipeline_version: number;
  stage: string;
  amount: string | null;
  lost_reason: string | null;
  owner_user_id: string | null;
  team_id: string | null;
  created_at: Date;
  financial: boolean;
}

const COLUMNS = {
  tenant: 'd.tenant_id',
  businessUnit: 't.business_unit_id',
  team: 'd.team_id',
  owner: 'd.owner_user_id',
};

/** Deals of the period in the dashboard scope, with whether each is in the financial scope. */
export async function dealRows(pool: Pool, access: Access, filters: Filters) {
  const scope = scopeFilter(access, DASHBOARD, { columns: COLUMNS, firstParameter: 5 });
  const financial = scopeFilter(access, FINANCIAL, {
    columns: COLUMNS,
    firstParameter: 5 + scope.values.length,
  });
  const { rows } = await pool.query<DealRow>(
    `SELECT d.record_id, r.fields ->> 'title' AS title, d.pipeline_key, d.pipeline_version, d.stage, d.amount::text AS amount,
            d.lost_reason, d.owner_user_id, d.team_id,
            coalesce(r.created_at, r.changed_at) AS created_at, (${financial.text}) AS financial
       FROM sale.deal d
       JOIN sale.crm_record r
         ON r.tenant_id = d.tenant_id AND r.entity = 'deal' AND r.record_id = d.record_id
       LEFT JOIN orgs.team t ON t.id = d.team_id
      WHERE d.tenant_id = $1 AND coalesce(r.created_at, r.changed_at) >= $2
        AND coalesce(r.created_at, r.changed_at) < $3 AND ($4::uuid IS NULL OR d.team_id = $4)
        AND ${scope.text}
      ORDER BY coalesce(r.created_at, r.changed_at) DESC, d.record_id`,
    [
      access.tenantId,
      filters.from,
      filters.to,
      filters.teamId,
      ...scope.values,
      ...financial.values,
    ],
  );
  return rows;
}

/** Each deal's outcome by its pinned stage (a stage no pipeline knows counts as open). */
export async function outcomesOf(pool: Pool, tenantId: string, rows: DealRow[]) {
  const stageOf = await dealStageResolver(pool, tenantId, rows);
  return rows.map((row): Outcome => stageOf(row)?.outcome ?? 'open');
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

export function dealSections(access: Access, rows: DealRow[], outcomes: Outcome[]) {
  const visible = dealFieldsVisible(access);
  const counts = { open: 0, won: 0, lost: 0 };
  const reasons = new Map<string | null, number>();
  const owners = new Map<string, Record<Outcome, number>>();
  let wonAmount = 0;
  rows.forEach((row, index) => {
    const outcome = outcomes[index] ?? 'open';
    counts[outcome] += 1;
    if (outcome === 'won' && row.financial) wonAmount += Number(row.amount ?? 0);
    if (outcome === 'lost') reasons.set(row.lost_reason, (reasons.get(row.lost_reason) ?? 0) + 1);
    if (!row.owner_user_id) return;
    const owner = owners.get(row.owner_user_id) ?? { open: 0, won: 0, lost: 0 };
    owner[outcome] += 1;
    owners.set(row.owner_user_id, owner);
  });
  const closed = counts.won + counts.lost;
  const money = hasPermission(access, FINANCIAL) && visible.amount;
  const lostReasons = [...reasons]
    .map(([reason, deals]) => ({ reason, deals }))
    .sort((a, b) => b.deals - a.deals || (a.reason ?? '').localeCompare(b.reason ?? '', 'fa'));
  return {
    counts,
    winRate: closed ? round(counts.won / closed, 4) : null,
    wonAmount: money ? round(wonAmount, 2) : undefined,
    lostReasons: visible.lostReason ? lostReasons : undefined,
    owners,
  };
}
