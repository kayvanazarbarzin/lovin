// Ending the publish step (T-324): once every publication of a review has a receipt or evidence,
// the review's open publish card moves to `published` (all posted natively) or `exported` (one
// was posted by hand) through the tasks module, as a person: the one who gave the evidence, or for
// a native post the one who asked for that publication, with their permissions of now. A close that
// failed (permission lost, engine down) is retried by the worker every minute (T-324b) until it
// succeeds or someone allowed to drag the card does. The review hook allows these outcomes only
// then, so a card dragged early is refused `publication_pending`.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import type { Pool } from 'pg';
import { moveOpenCard, type Caller, type TransitionDeps } from '../tasks/index.ts';

type CloseDeps = Omit<TransitionDeps, 'hooks'>;
const RETRY_BATCH = 50;
import { publicationOutcome } from './publications.ts';
import { REVIEW_CARD } from './review.ts';
import { reviewHook } from './review-hook.ts';

export async function closePublishStep(deps: CloseDeps, caller: Caller, reviewId: string) {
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

/**
 * Closes publish steps still open a minute after their last publication was done (the close as
 * the person failed), as the one who gave the last evidence, else who asked for the last
 * publication. A refusal waits for the next pass; an engine or database error is thrown once the
 * batch is through. Always false: the worker then waits for its next pass.
 */
export async function retryPublishCloses(deps: CloseDeps & { tenantId: string }) {
  const { rows } = await deps.pool.query<{ review_id: string; user_id: string }>(
    `SELECT p.review_id,
            (array_agg(coalesce(p.evidence_by, p.requested_by) ORDER BY p.updated_at DESC))[1]
              AS user_id
       FROM cntn.publication p JOIN cntn.review r ON r.id = p.review_id
      WHERE r.tenant_id = $1 AND r.status = 'scheduled' AND p.touchpoint_id IS NULL
        AND p.status <> 'cancelled'
      GROUP BY p.review_id
     HAVING bool_and(p.status = 'published') AND max(p.updated_at) < now() - interval '1 minute'
      ORDER BY max(p.updated_at) LIMIT $2`,
    [deps.tenantId, RETRY_BATCH],
  );
  let failure: unknown;
  for (const row of rows) {
    try {
      const caller = await requesterCaller(deps.pool, {
        tenantId: deps.tenantId,
        userId: row.user_id,
      });
      if (caller) await closePublishStep(deps, caller, row.review_id);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
  return false;
}
