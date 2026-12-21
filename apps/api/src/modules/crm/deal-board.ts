// GET /deals/boards/{pipelineKey} (SALE-006) in the task board shape: columns holding cards, read
// from the `sale` projection within the caller's scope. Columns follow the published pipeline
// version. A deal still on an older version keeps that version's moves (`allowed_targets`), and a
// stage that a later version removed still shows as a column, so no deal disappears from the board.
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { labelIn, type LabelLocale, type Pipeline, type PipelineStage } from '@lavin/settings';
import type { Pool } from 'pg';
import { visibleFields } from './deal-report.ts';
import { pipelinesAt } from './deals.ts';

interface Row {
  record_id: string;
  revision: number;
  owner_user_id: string | null;
  owner_name: string | null;
  fields: Record<string, unknown>;
}

/**
 * Scope columns of a deal read as `d` (`sale.crm_record` or the `sale.deal` view) joined with
 * `DEAL_TEAM_JOIN`. The business unit is the team's: Corteza sets the record's `bu_id` from its
 * team at creation and neither changes later, so lists match the single-record check (T-564).
 */
export const DEAL_SCOPE_COLUMNS = {
  tenant: 'd.tenant_id',
  team: 'd.team_id',
  businessUnit: 't.business_unit_id',
  assignee: 'd.owner_user_id',
  owner: 'd.owner_user_id',
};
export const DEAL_TEAM_JOIN = 'LEFT JOIN orgs.team t ON t.id = d.team_id';

async function scopedDeals(pool: Pool, access: Access, key: string) {
  const scope = scopeFilter(access, 'crm.deal.view', {
    columns: DEAL_SCOPE_COLUMNS,
    firstParameter: 2,
  });
  const { rows } = await pool.query<Row>(
    `SELECT d.record_id, d.revision, d.owner_user_id, owner.display_name AS owner_name, d.fields
       FROM sale.crm_record d ${DEAL_TEAM_JOIN}
       LEFT JOIN orgs.user_profile owner
         ON owner.tenant_id = d.tenant_id AND owner.id = d.owner_user_id
      WHERE d.entity = 'deal' AND NOT d.deleted AND d.fields->>'pipeline_key' = $1 AND ${scope.text}
      ORDER BY d.changed_at DESC LIMIT 500`,
    [key, ...scope.values],
  );
  return rows;
}

/** The pipeline with this key in each pinned version, read once per version. */
export async function pinnedPipelines(
  pool: Pool,
  tenantId: string,
  key: string,
  versions: number[],
) {
  const found = new Map<number, Pipeline>();
  for (const version of new Set(versions)) {
    const pinned = await pipelinesAt(pool, tenantId, version);
    const pipeline = pinned?.pipelines.find((item) => item.key === key);
    if (pipeline) found.set(version, pipeline);
  }
  return found;
}

/** A card; `amount` is null when unset or when a `crm.deal` field policy hides or masks it (T-565). */
function card(access: Access, row: Row, pipeline: Pipeline | undefined) {
  const stage = String(row.fields['stage'] ?? '');
  const amount = visibleFields(access).amount ? row.fields['amount'] : null;
  return {
    id: recordAggregateId(access.tenantId, 'deal', row.record_id),
    title: typeof row.fields['title'] === 'string' ? row.fields['title'] : '',
    amount: typeof amount === 'number' ? amount : null,
    owner_id: row.owner_user_id,
    owner_name: row.owner_name,
    stage_id: stage,
    pipeline_version: Number(row.fields['pipeline_version'] ?? 0),
    allowed_targets: pipeline?.transitions[stage] ?? [],
    version: row.revision,
  };
}

type Card = ReturnType<typeof card>;

/** Published stages first, then stages only older versions still hold. */
function boardColumns(
  published: Pipeline,
  older: Iterable<Pipeline>,
  cards: Card[],
  locale: LabelLocale,
) {
  const stages = new Map<string, PipelineStage>(published.stages.map((item) => [item.id, item]));
  for (const pipeline of older)
    for (const stage of pipeline.stages)
      if (!stages.has(stage.id) && cards.some((item) => item.stage_id === stage.id))
        stages.set(stage.id, stage);
  return [...stages.values()].map(({ id, name, probability, outcome }) => ({
    id,
    name: labelIn(name, locale),
    probability,
    outcome: outcome ?? null,
    deals: cards.filter((item) => item.stage_id === id),
  }));
}

/** The board with pipeline and stage names in `locale` (T-352). */
export async function dealBoard(pool: Pool, access: Access, key: string, locale: LabelLocale) {
  const published = await pipelinesAt(pool, access.tenantId);
  const pipeline = published?.pipelines.find((item) => item.key === key);
  if (!published || !pipeline) return null;
  const rows = await scopedDeals(pool, access, key);
  const versions = rows.map((row) => Number(row.fields['pipeline_version'] ?? 0));
  const pinned = await pinnedPipelines(pool, access.tenantId, key, versions);
  const cards = rows.map((row) =>
    card(access, row, pinned.get(Number(row.fields['pipeline_version'] ?? 0))),
  );
  return {
    id: pipeline.key,
    name: labelIn(pipeline.name, locale),
    version: published.version,
    columns: boardColumns(pipeline, pinned.values(), cards, locale),
  };
}
