// Server-side reads of the deal pages (T-541). `null` means the API refused or hides the item (an
// unknown pipeline is 404 too); the page then shows "forbidden" or the empty state.
import type { Session } from '../../lib/auth/store.ts';
import { readJson } from './load.ts';
import type { Deal, DealBoard, PipelineItem } from './deal-model.ts';
import type { DealLines } from './deal-lines-model.ts';
import type { DealTimelineItem } from './deal-timeline-model.ts';

export async function loadPipelines(session: Session) {
  return (await readJson<{ items: PipelineItem[] }>(session, '/deals/boards'))?.items ?? null;
}

export function loadDealBoard(session: Session, pipelineKey: string) {
  return readJson<DealBoard>(session, `/deals/boards/${encodeURIComponent(pipelineKey)}`);
}

export function loadDeal(session: Session, id: string) {
  return readJson<Deal>(session, `/deals/${id}`);
}

/** T-554: null while ERP lines are off for the tenant or the deal is out of scope. */
export function loadDealLines(session: Session, id: string) {
  return readJson<DealLines>(session, `/deals/${id}/lines`);
}

/** T-579: the deal's own timeline, 20 a page; `cursor` is the API's opaque next_cursor. */
export function loadDealTimeline(session: Session, id: string, cursor?: string) {
  const params = new URLSearchParams({ limit: '20' });
  if (cursor) params.set('cursor', cursor.slice(0, 1000));
  return readJson<{ items: DealTimelineItem[]; next_cursor: string | null }>(
    session,
    `/deals/${id}/timeline?${params.toString()}`,
  );
}
