// GET /deals/boards/{pipelineKey} (SALE-006) in the task board shape: columns holding cards, read
// from the `sale` projection within the caller's scope. Columns follow the published pipeline
// version. A deal still on an older version keeps that version's moves (`allowed_targets`), and a
// stage that a later version removed still shows as a column, so no deal disappears from the board.
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { labelIn, type LabelLocale, type Pipeline, type PipelineStage } from '@lavin/settings';
import type { Pool } from 'pg';
import { pipelinesAt } from './deals.ts';

interface Row {
  record_id: string;
  revision: number;
  owner_user_id: string | null;
  fields: Record<string, unknown>;
}

/** Scope columns of `sale.crm_record` and of the `sale.deal` view (same names). */
export const DEAL_SCOPE_COLUMNS = {
  tenant: 'tenant_id',
  team: 'team_id',
  assignee: 'owner_user_id',
  owner: 'owner_user_id',
};

async function scopedDeals(pool: Pool, access: Access, key: string) {
  const scope = scopeFilter(access, 'crm.deal.view', {
    columns: DEAL_SCOPE_COLUMNS,
    firstParameter: 2,
  });
  const { rows } = await pool.query<Row>(
    `SELECT record_id, revision, owner_user_id, fields FROM sale.crm_record
      WHERE entity = 'deal' AND NOT deleted AND fields->>'pipeline_key' = $1 AND ${scope.text}
      ORDER BY changed_at DESC LIMIT 500`,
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

function card(access: Access, row: Row, pipeline: Pipeline | undefined) {
  const stage = String(row.fields['stage'] ?? '');
  return {
    id: recordAggregateId(access.tenantId, 'deal', row.record_id),
    title: typeof row.fields['title'] === 'string' ? row.fields['title'] : '',
    amount: typeof row.fields['amount'] === 'number' ? row.fields['amount'] : null,
    owner_id: row.owner_user_id,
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
