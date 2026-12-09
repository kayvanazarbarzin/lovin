// `content-review-starter` (T-316), run by apps/worker inbox-deduplicated:
// content.review.changed.v1 → a review in `in_review` without an instance starts BPM-CONTENT-01
// once (business key = review id) with the draft as related record, its business unit and its
// owner as the writer who gets rework tasks; a `superseded` review's instance is cancelled. The
// review row is locked, so a start and a supersede never interleave; re-running does nothing.
import type { EventHandler } from '@lavin/events';
import type { ClientBase } from 'pg';
import { CONTENT_PROCESS, REVIEW_CARD, REVIEW_CHANGED } from './review.ts';

export interface ReviewEngine {
  start(
    key: string,
    variables: Record<string, unknown>,
    businessKey?: string,
  ): Promise<{ id: string }>;
  cancel(processInstanceId: string, reason: string): Promise<boolean>;
}

interface Locked {
  status: string;
  process_instance_id: string | null;
  draft_id: string;
  business_unit_id: string;
  owner_id: string;
}

async function lockReview(tx: ClientBase, id: string, tenantId: string) {
  const { rows } = await tx.query<Locked>(
    `SELECT r.status, r.process_instance_id, r.draft_id, d.business_unit_id, d.owner_id
       FROM cntn.review r JOIN cntn.draft d ON d.id = r.draft_id
      WHERE r.id = $1 AND r.tenant_id = $2 FOR UPDATE OF r`,
    [id, tenantId],
  );
  return rows[0];
}

export function startContentReview(engine: ReviewEngine): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== REVIEW_CHANGED) return;
    const id = String(event.payload['review_id']);
    const review = await lockReview(tx, id, event.tenant_id);
    if (review?.status === 'superseded' && review.process_instance_id) {
      await engine.cancel(review.process_instance_id, 'superseded');
      return;
    }
    if (review?.status !== 'in_review' || review.process_instance_id) return;
    const variables = {
      lavinRelatedType: REVIEW_CARD,
      lavinRelatedId: review.draft_id,
      lavinBusinessUnitId: review.business_unit_id,
      lavinWriterId: review.owner_id,
    };
    const instance = await engine.start(CONTENT_PROCESS, variables, id);
    await tx.query(
      'UPDATE cntn.review SET process_instance_id = $2, version = version + 1 WHERE id = $1',
      [id, instance.id],
    );
  };
}
