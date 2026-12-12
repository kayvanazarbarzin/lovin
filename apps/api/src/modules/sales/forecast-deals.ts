// Deals for the forecast (T-504): the open and won deals of a filter (the caller's scope, or one
// team for the weekly snapshot) with their stage probability and outcome (pinned pipeline
// version), when each won deal was won (its last accepted move onto its stage in the audit trail,
// else its last change) and the owners of one owner type it counts for: its owner user, its team,
// or the customer groups / territories its account belongs to.
import { recordAggregateId } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { dealStageResolver, FORECAST_CATEGORIES } from '../crm/index.ts';
import type { Category, ForecastDeal } from './forecast.ts';
import type { OwnerType } from './quota-schema.ts';

/** A SQL condition over `d` (sale.deal), `r` (sale.crm_record) and `t` (orgs.team), from $2. */
export interface DealFilter {
  text: string;
  values: unknown[];
}

const LIVE_GROUP = `JOIN sale.customer_group g ON g.id = m.group_id AND g.deleted_at IS NULL
  WHERE m.tenant_id = d.tenant_id AND m.member AND m.account_id::text = r.fields->>'account_id'`;

const OWNERS: Record<OwnerType, string> = {
  user: 'array_remove(ARRAY[d.owner_user_id], NULL)',
  team: 'array_remove(ARRAY[d.team_id], NULL)',
  group: `ARRAY(SELECT m.group_id FROM sale.customer_group_member m ${LIVE_GROUP})`,
  territory: `ARRAY(SELECT DISTINCT y.id FROM sale.territory y
     JOIN sale.customer_group_member m ON m.group_id = ANY (y.group_ids) ${LIVE_GROUP}
       AND y.tenant_id = d.tenant_id AND y.deleted_at IS NULL)`,
};

interface Row {
  record_id: string;
  title: string | null;
  owner_user_id: string | null;
  team_id: string | null;
  pipeline_key: string;
  pipeline_version: number;
  stage: string;
  amount: number | null;
  expected_close: string | null;
  category: string | null;
  changed_at: Date;
  owners: string[];
}

type Db = Pool;

async function dealRows(db: Db, tenantId: string, ownerType: OwnerType, filter: DealFilter) {
  const { rows } = await db.query<Row>(
    `SELECT r.record_id, r.fields->>'title' AS title, d.owner_user_id, d.team_id, d.pipeline_key,
            d.pipeline_version, d.stage, d.amount::float8 AS amount,
            r.fields->>'expected_close' AS expected_close,
            r.fields->>'forecast_category' AS category, d.changed_at,
            ${OWNERS[ownerType]} AS owners
       FROM sale.deal d
       JOIN sale.crm_record r
         ON r.tenant_id = d.tenant_id AND r.entity = 'deal' AND r.record_id = d.record_id
       LEFT JOIN orgs.team t ON t.id = d.team_id
      WHERE d.tenant_id = $1 AND ${filter.text}`,
    [tenantId, ...filter.values],
  );
  return rows;
}

/** When each deal last moved onto `stage` (aggregate id → instant). */
async function movedOnto(db: Db, tenantId: string, deals: { id: string; stage: string }[]) {
  const { rows } = await db.query<{ entity_id: string; at: Date }>(
    `SELECT a.entity_id, max(a.occurred_at) AS at
       FROM logs.audit_event a
       JOIN unnest($2::text[], $3::text[]) AS w(entity_id, stage)
         ON w.entity_id = a.entity_id AND a.changes ->> 'to_stage' = w.stage
      WHERE a.tenant_id = $1 AND a.entity_type = 'deal' AND a.outcome = 'success'
        AND a.action = 'crm.deal.transition'
      GROUP BY a.entity_id`,
    [tenantId, deals.map((deal) => deal.id), deals.map((deal) => deal.stage)],
  );
  return new Map(rows.map((row) => [row.entity_id, row.at]));
}

const categoryOf = (value: string | null): Category =>
  FORECAST_CATEGORIES.find((item) => item === value) ?? 'pipeline';

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export async function forecastDeals(
  db: Db,
  query: { tenantId: string; ownerType: OwnerType; filter: DealFilter },
): Promise<ForecastDeal[]> {
  const rows = await dealRows(db, query.tenantId, query.ownerType, query.filter);
  const stageOf = await dealStageResolver(db, query.tenantId, rows);
  const live = rows.flatMap((row) => {
    const stage = stageOf(row);
    if (!stage || stage.outcome === 'lost') return [];
    const id = recordAggregateId(query.tenantId, 'deal', row.record_id);
    return [{ row, id, probability: stage.probability, won: stage.outcome === 'won' }];
  });
  const won = live.filter((deal) => deal.won).map(({ id, row }) => ({ id, stage: row.stage }));
  const wonAt = won.length ? await movedOnto(db, query.tenantId, won) : new Map<string, Date>();
  return live.map(({ row, id, probability, won: isWon }) => ({
    recordId: row.record_id,
    title: row.title ?? '',
    ownerId: row.owner_user_id,
    teamId: row.team_id,
    amount: row.amount ?? 0,
    probability,
    status: isWon ? 'won' : 'open',
    category: categoryOf(row.category),
    closesOn: row.expected_close && DAY.test(row.expected_close) ? row.expected_close : null,
    wonAt: isWon ? (wonAt.get(id) ?? row.changed_at) : null,
    owners: row.owners,
  }));
}
