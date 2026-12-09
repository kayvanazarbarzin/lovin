// The stage a deal is on, read with the pipeline version the deal pinned, else the published one
// (as the funnel report and the deal board read it). Shared by the ROI report (T-329) and the
// dashboard (T-330), which classify many deals at once.
import type { Pipeline, PipelineStage } from '@lavin/settings';
import type { Pool } from 'pg';
import { pinnedPipelines } from './deal-board.ts';
import { pipelinesAt } from './deals.ts';

export interface DealStageRef {
  pipeline_key: string;
  pipeline_version: number;
  stage: string;
}

/** Loads every pipeline version the deals pinned once; then resolves stages without I/O. */
export async function dealStageResolver(pool: Pool, tenantId: string, deals: DealStageRef[]) {
  const published = new Map(
    ((await pipelinesAt(pool, tenantId))?.pipelines ?? []).map((item) => [item.key, item]),
  );
  const pinned = new Map<string, Map<number, Pipeline>>();
  for (const key of new Set(deals.map((deal) => deal.pipeline_key))) {
    const versions = deals
      .filter((deal) => deal.pipeline_key === key)
      .map((deal) => deal.pipeline_version);
    pinned.set(key, await pinnedPipelines(pool, tenantId, key, versions));
  }
  const stageIn = (deal: DealStageRef, pipeline?: Pipeline) =>
    pipeline?.stages.find((stage) => stage.id === deal.stage);
  return (deal: DealStageRef): PipelineStage | undefined =>
    stageIn(deal, pinned.get(deal.pipeline_key)?.get(deal.pipeline_version)) ??
    stageIn(deal, published.get(deal.pipeline_key));
}
