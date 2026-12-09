// Stage velocity (T-330, SALE-009 «سرعت مراحل»): how long deals stayed on each stage, from the
// audit trail of their creation and accepted moves (`crm.deal.create`, `crm.deal.transition` with
// from/to stage) — the only history of a deal's stages. A stay ends when the deal leaves the stage;
// stays that ended in the period count, for deals of the caller's dashboard scope (and team).
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import type { Filters } from './filters.ts';
import { DASHBOARD } from './options.ts';

export interface StageStay {
  pipeline_key: string;
  stage: string;
  stays: number;
  average_days: number;
}

async function scopedDeals(pool: Pool, access: Access, filters: Filters) {
  const scope = scopeFilter(access, DASHBOARD, {
    columns: {
      tenant: 'd.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 'd.team_id',
      owner: 'd.owner_user_id',
    },
    firstParameter: 3,
  });
  const { rows } = await pool.query<{ record_id: string; pipeline_key: string }>(
    `SELECT d.record_id, d.pipeline_key FROM sale.deal d
       LEFT JOIN orgs.team t ON t.id = d.team_id
      WHERE d.tenant_id = $1 AND ($2::uuid IS NULL OR d.team_id = $2) AND ${scope.text}`,
    [access.tenantId, filters.teamId, ...scope.values],
  );
  return rows;
}

export async function stageVelocity(pool: Pool, access: Access, filters: Filters) {
  const deals = await scopedDeals(pool, access, filters);
  if (!deals.length) return [];
  const ids = deals.map((deal) => recordAggregateId(access.tenantId, 'deal', deal.record_id));
  const { rows } = await pool.query<StageStay>(
    `WITH deal AS (
       SELECT * FROM unnest($2::text[], $3::text[]) AS d(entity_id, pipeline_key)),
     event AS (
       SELECT a.entity_id, a.action, a.changes ->> 'from_stage' AS from_stage, a.occurred_at,
              lag(a.occurred_at) OVER (PARTITION BY a.entity_id ORDER BY a.occurred_at, a.seq)
                AS entered_at
         FROM logs.audit_event a
        WHERE a.tenant_id = $1 AND a.entity_type = 'deal' AND a.outcome = 'success'
          AND a.action IN ('crm.deal.create', 'crm.deal.transition')
          AND a.entity_id = ANY ($2::text[]))
     SELECT deal.pipeline_key, e.from_stage AS stage, count(*)::int AS stays,
            round((avg(extract(epoch FROM e.occurred_at - e.entered_at)) / 86400)::numeric, 2)::float
              AS average_days
       FROM event e JOIN deal ON deal.entity_id = e.entity_id
      WHERE e.action = 'crm.deal.transition' AND e.entered_at IS NOT NULL
        AND e.from_stage IS NOT NULL AND e.occurred_at >= $4 AND e.occurred_at < $5
      GROUP BY 1, 2
      ORDER BY 1, 2`,
    [access.tenantId, ids, deals.map((deal) => deal.pipeline_key), filters.from, filters.to],
  );
  return rows;
}
