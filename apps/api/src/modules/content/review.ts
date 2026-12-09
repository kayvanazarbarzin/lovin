// Content approval cycles (PRD MKT-005, AT-16, T-316). A review is one BPM-CONTENT-01 run for one
// draft and names the version under review; its status mirrors the process stage and every
// decision is an append-only step. Each change writes an audit row and
// `content.review.changed.v1`; the `content-review-starter` consumer starts the engine instance of
// a review in `in_review` and cancels the instance of a superseded one.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { Actor } from './assets.ts';
import { recordContent } from './content-record.ts';
import type { DraftRow } from './drafts.ts';
import { cancelPublications } from './publications.ts';

export const REVIEW_CHANGED = 'content.review.changed.v1';
export const CONTENT_PROCESS = 'BPM-CONTENT-01';
/** `related_type` of the process's cards. */
export const REVIEW_CARD = 'content_draft';

export type ReviewStatus =
  | 'in_review'
  | 'in_approval'
  | 'changes_requested'
  | 'approved'
  | 'scheduled'
  | 'published'
  | 'exported'
  | 'superseded'
  | 'withdrawn';
export type ReviewStep =
  'submit' | 'review' | 'approve' | 'revise' | 'schedule' | 'publish' | 'supersede';

/** A new version during these stages restarts the approval: an approved version stays frozen. */
const REOPENED_BY_EDIT: ReadonlySet<string> = new Set([
  'in_review',
  'in_approval',
  'approved',
  'scheduled',
]);

export interface ReviewRow {
  id: string;
  draft_id: string;
  version_number: number;
  status: ReviewStatus;
  process_instance_id: string | null;
  submitted_by: string;
  /** Publication time set by the schedule step or a calendar move (T-323). */
  publish_at: Date | null;
  version: string;
  created_at: Date;
  updated_at: Date;
}
export interface StepRow {
  review_id: string;
  version_number: number;
  step: ReviewStep;
  outcome: string;
  reason: string | null;
  actor_id: string;
  created_at: Date;
}

/** SQL list of the stages that end a review. */
export const CLOSED = "('published', 'exported', 'superseded', 'withdrawn')";

const COLUMNS = `r.id, r.draft_id, r.version_number, r.status, r.process_instance_id, r.submitted_by,
  r.publish_at, r.version, r.created_at, r.updated_at`;

/** The draft's review that is not finished or superseded, locked. */
export async function lockOpenReview(tx: ClientBase, draftId: string) {
  const { rows } = await tx.query<ReviewRow>(
    `SELECT ${COLUMNS} FROM cntn.review r
      WHERE r.draft_id = $1 AND r.status NOT IN ${CLOSED} FOR UPDATE`,
    [draftId],
  );
  return rows[0];
}

/** The draft's review that is not finished or superseded, unlocked. */
export async function findOpenReview(db: Queryable, draftId: string) {
  const { rows } = await db.query<ReviewRow>(
    `SELECT ${COLUMNS} FROM cntn.review r WHERE r.draft_id = $1 AND r.status NOT IN ${CLOSED}`,
    [draftId],
  );
  return rows[0];
}

export async function listReviews(db: Queryable, draftId: string) {
  const reviews = await db.query<ReviewRow>(
    `SELECT ${COLUMNS} FROM cntn.review r WHERE r.draft_id = $1 ORDER BY r.created_at DESC, r.id`,
    [draftId],
  );
  const steps = await db.query<StepRow>(
    `SELECT s.review_id, s.version_number, s.step, s.outcome, s.reason, s.actor_id, s.created_at
       FROM cntn.review_step s JOIN cntn.review r ON r.id = s.review_id
      WHERE r.draft_id = $1 ORDER BY s.created_at, s.id`,
    [draftId],
  );
  return reviews.rows.map((review) => ({
    ...review,
    steps: steps.rows.filter((step) => step.review_id === review.id),
  }));
}

export async function addStep(
  tx: ClientBase,
  actor: Actor,
  step: { review: ReviewRow; step: ReviewStep; outcome: string; reason?: string | null },
) {
  await tx.query(
    `INSERT INTO cntn.review_step (tenant_id, review_id, version_number, step, outcome, reason, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      actor.access.tenantId,
      step.review.id,
      step.review.version_number,
      step.step,
      step.outcome,
      step.reason ?? null,
      actor.actorId,
    ],
  );
}

/** Audit row (action = the permission used) + `content.review.changed.v1`. */
export async function recordReview(
  tx: ClientBase,
  actor: Actor,
  change: { review: ReviewRow; action: string },
) {
  const { review } = change;
  const payload = {
    review_id: review.id,
    draft_id: review.draft_id,
    version_number: review.version_number,
    status: review.status,
  };
  const publishAt = review.publish_at?.toISOString() ?? null;
  await recordContent(tx, actor, {
    entity: 'review',
    id: review.id,
    version: Number(review.version),
    action: change.action,
    changes: {
      status: review.status,
      version_number: review.version_number,
      publish_at: publishAt,
    },
    payload,
  });
}

/**
 * Moves a locked review to `status` (and, for a resubmission, to a newer version; for a schedule
 * or a calendar move, to a new publication time).
 */
export async function setStatus(
  tx: ClientBase,
  review: ReviewRow,
  change: { status: ReviewStatus; versionNumber?: number; publishAt?: Date | null },
) {
  const { rows } = await tx.query<ReviewRow>(
    `UPDATE cntn.review r SET status = $2, version_number = $3, publish_at = COALESCE($4, publish_at),
            version = r.version + 1, updated_at = now()
      WHERE r.id = $1 RETURNING ${COLUMNS}`,
    [
      review.id,
      change.status,
      change.versionNumber ?? review.version_number,
      change.publishAt ?? null,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('review not updated');
  return row;
}

async function insertReview(tx: ClientBase, actor: Actor, draft: DraftRow) {
  const { rows } = await tx.query<ReviewRow>(
    `INSERT INTO cntn.review AS r (tenant_id, draft_id, version_number, status, submitted_by)
     VALUES ($1, $2, $3, 'in_review', $4) RETURNING ${COLUMNS}`,
    [actor.access.tenantId, draft.id, draft.current_version, actor.actorId],
  );
  const row = rows[0];
  if (!row) throw new Error('review not created');
  return row;
}

/** Sends the draft's current version to review; the caller locked the draft (edit scope). */
export async function submitDraft(tx: ClientBase, actor: Actor, draft: DraftRow) {
  if (await lockOpenReview(tx, draft.id)) return null;
  const review = await insertReview(tx, actor, draft);
  await addStep(tx, actor, { review, step: 'submit', outcome: 'submitted' });
  await recordReview(tx, actor, { review, action: 'content.draft.submit' });
  return review;
}

/**
 * A new version was saved (`draft` is the updated row): an open review in review, approval,
 * approved or scheduled is superseded (its publications not yet started are cancelled, T-324) and
 * the new version goes back to review. Rework (`changes_requested`) keeps its review: the writer
 * resubmits through the rework task.
 */
export async function reviewNewVersion(tx: ClientBase, actor: Actor, draft: DraftRow) {
  const open = await lockOpenReview(tx, draft.id);
  if (!open || !REOPENED_BY_EDIT.has(open.status)) return null;
  const superseded = await setStatus(tx, open, { status: 'superseded' });
  await addStep(tx, actor, { review: superseded, step: 'supersede', outcome: 'new_version' });
  await recordReview(tx, actor, { review: superseded, action: 'content.draft.edit' });
  await cancelPublications(tx, actor, superseded.id);
  const review = await insertReview(tx, actor, draft);
  await addStep(tx, actor, { review, step: 'submit', outcome: 'new_version' });
  await recordReview(tx, actor, { review, action: 'content.draft.edit' });
  return review;
}
