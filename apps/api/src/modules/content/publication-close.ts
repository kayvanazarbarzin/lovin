// Ending the publish step (T-324): once every publication of a review has a receipt or evidence,
// the review's open publish card moves to `published` (all posted natively) or `exported` (one
// was posted by hand) through the tasks module, as a person: the one who gave the evidence, or for
// a native post the one who asked for that publication, with their permissions of now (a lost
// permission or an engine failure leaves the card for someone allowed to drag it; nothing retries
// it). The review hook allows these outcomes only then, so a card dragged early is refused
// `publication_pending`.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import type { Pool } from 'pg';
import { moveOpenCard, type Caller, type TransitionDeps } from '../tasks/index.ts';
import { publicationOutcome } from './publications.ts';
import { REVIEW_CARD } from './review.ts';
import { reviewHook } from './review-hook.ts';

export async function closePublishStep(
  deps: Omit<TransitionDeps, 'hooks'>,
  caller: Caller,
  reviewId: string,
) {
  const outcome = await publicationOutcome(deps.pool, reviewId);
  if (!outcome) return null;
  const { rows } = await deps.pool.query<{ process_instance_id: string }>(
    `SELECT process_instance_id FROM cntn.review
      WHERE id = $1 AND status = 'scheduled' AND process_instance_id IS NOT NULL`,
    [reviewId],
  );
  const instance = rows[0]?.process_instance_id;
  if (!instance) return null;
  const transition = { ...deps, hooks: { [REVIEW_CARD]: reviewHook } };
  return moveOpenCard(transition, caller, {
    processInstanceId: instance,
    taskKeys: ['publish'],
    outcome,
    formData: {},
  });
}

/** The person who asked for a publication, with their current access; null when gone. */
export async function requesterCaller(
  pool: Pool,
  input: { tenantId: string; userId: string },
): Promise<Caller | null> {
  const { rows } = await pool.query<{ keycloak_sub: string }>(
    'SELECT keycloak_sub FROM orgs.user_profile WHERE id = $1 AND tenant_id = $2',
    [input.userId, input.tenantId],
  );
  const subject = rows[0]?.keycloak_sub;
  if (!subject) return null;
  const principal = { kind: 'user' as const, subject, tenantId: input.tenantId, groups: [] };
  const access = await loadAccess(pool, principal);
  if (access.userId !== input.userId) return null;
  return { access, actorId: input.userId, correlationId: randomUUID() };
}
