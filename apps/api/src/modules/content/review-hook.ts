// Content rules on BPM-CONTENT-01 cards (T-316), run by the task transition in the move's
// transaction (hook for `related_type = content_draft`). Before the engine is asked: the card must
// belong to the draft's open review, the caller needs the step's permission on the draft (review,
// approve, publish, or edit for rework), an approver may not be the draft's owner or the author of
// the version under review (409 `approver_is_author`), a rework request needs a reason (422), and a
// schedule or calendar move needs a future `publish_at` (422); a move inside the freeze window must
// go back to approval (409 `reapproval_required`, T-323); the publish step ends as `published` or
// `exported` only when every publication has a receipt or evidence, with the matching outcome (409
// `publication_pending`, T-324), and its time no longer moves once one has started (409
// `publication_started`, T-324b). After the engine accepted: the review moves to the next stage
// (with its new publication time) and the decision becomes a step.
import { normalizePersian } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import type { CardMove, HookRefusal, TransitionHook } from '../tasks/index.ts';
import { brandguardBlock } from './brandguard.ts';
import { findDraft } from './drafts.ts';
import { lockPublicationsStarted, publicationOutcome } from './publications.ts';
import {
  addStep,
  CLOSED,
  recordReview,
  setStatus,
  type ReviewRow,
  type ReviewStatus,
  type ReviewStep,
} from './review.ts';
import { DATED_OUTCOMES, insideFreeze, publishAtOf } from './schedule-rule.ts';

const PUBLISH = 'content.draft.publish';
const STEPS: Record<string, { step: ReviewStep; permission: string }> = {
  review: { step: 'review', permission: 'content.draft.review' },
  approve: { step: 'approve', permission: 'content.draft.approve' },
  revise: { step: 'revise', permission: 'content.draft.edit' },
  schedule: { step: 'schedule', permission: PUBLISH },
  publish: { step: 'publish', permission: PUBLISH },
};
/** `<task key>:<outcome>` → stage after the engine completed the task. */
const NEXT: Record<string, ReviewStatus> = {
  'review:reviewed': 'in_approval',
  'review:changes_requested': 'changes_requested',
  'approve:approved': 'approved',
  'approve:changes_requested': 'changes_requested',
  'revise:resubmitted': 'in_review',
  'schedule:scheduled': 'scheduled',
  'schedule:changes_requested': 'changes_requested',
  'revise:withdrawn': 'withdrawn',
  'publish:published': 'published',
  'publish:exported': 'exported',
  'publish:rescheduled': 'scheduled',
  'publish:reapproval': 'in_approval',
};
const REWORK = 'changes_requested';
const REASON_MAX = 2000;

type Context = ReviewRow & { owner_id: string; author_id: string; current_version: number };

/** The open review whose engine instance the card belongs to, locked, with its draft's people. */
async function reviewOf(tx: ClientBase, move: CardMove) {
  const { rows } = await tx.query<Context>(
    `SELECT r.id, r.draft_id, r.version_number, r.status, r.process_instance_id, r.submitted_by,
            r.publish_at, r.version, r.created_at, r.updated_at, d.owner_id,
            v.created_by AS author_id,
            d.current_version
       FROM cntn.review r
       JOIN cntn.draft d ON d.id = r.draft_id
       JOIN cntn.draft_version v ON v.draft_id = r.draft_id AND v.number = r.version_number
      WHERE r.process_instance_id = $1 AND r.tenant_id = $2 AND r.draft_id::text = $3
        AND r.status NOT IN ${CLOSED}
      FOR UPDATE OF r`,
    [move.task.process_instance_id, move.caller.access.tenantId, move.task.related_id],
  );
  return rows[0];
}

function reasonOf(formData: Record<string, unknown>) {
  const value = formData['reason'];
  const text = typeof value === 'string' ? normalizePersian(value).trim() : '';
  return text.length > 0 && text.length <= REASON_MAX ? text : null;
}

function formRefusal(move: CardMove): HookRefusal | null {
  if (move.outcome === REWORK && !reasonOf(move.formData))
    return {
      kind: 'invalid_form',
      errors: [{ path: 'form_data.reason', message: `required, 1–${REASON_MAX} characters` }],
    };
  const publishAt = publishAtOf(move.formData);
  if (DATED_OUTCOMES.has(move.outcome) && !(publishAt && publishAt > new Date()))
    return {
      kind: 'invalid_form',
      errors: [{ path: 'form_data.publish_at', message: 'required, a future ISO instant' }],
    };
  return null;
}

const ENDINGS: ReadonlySet<string> = new Set(['published', 'exported']);
const TIME_MOVES: ReadonlySet<string> = new Set(['rescheduled', 'reapproval']);

/** The publish step never ends in success without receipts or evidence (T-324), and a post under
 * way keeps its time (T-324b); other steps have no path to these outcomes, which the engine
 * refuses (AT-06). */
async function publicationRefusal(tx: ClientBase, move: CardMove, review: Context) {
  if (move.task.task_key !== 'publish') return null;
  if (TIME_MOVES.has(move.outcome))
    return (await lockPublicationsStarted(tx, review.id))
      ? ({ kind: 'rejected', reason: 'publication_started' } as const)
      : null;
  if (!ENDINGS.has(move.outcome)) return null;
  if ((await publicationOutcome(tx, review.id)) === move.outcome) return null;
  return { kind: 'rejected', reason: 'publication_pending' } as const;
}

/** A plain move is refused when the current or the new time is inside the freeze window. */
async function freezeRefusal(tx: ClientBase, move: CardMove, review: Context) {
  if (move.outcome !== 'rescheduled') return null;
  const times = [review.publish_at, publishAtOf(move.formData)];
  if (!(await insideFreeze(tx, move.caller.access.tenantId, times))) return null;
  return { kind: 'rejected', reason: 'reapproval_required' } as const;
}

/** T-319: a version is approved only after its brandguard check ran and did not fail. */
async function brandguardRefusal(tx: ClientBase, move: CardMove, review: Context) {
  if (move.task.task_key !== 'approve' || move.outcome !== 'approved') return null;
  const reason = await brandguardBlock(tx, review.draft_id, review.version_number);
  return reason ? ({ kind: 'rejected', reason } as const) : null;
}

async function check(tx: ClientBase, move: CardMove): Promise<HookRefusal | null> {
  const step = STEPS[move.task.task_key ?? ''];
  const review = step ? await reviewOf(tx, move) : undefined;
  if (!step || !review) return { kind: 'rejected', reason: 'review_closed' };
  const { access, actorId } = move.caller;
  const draft = await findDraft(tx, access, { id: review.draft_id, permission: step.permission });
  if (!draft) return { kind: 'forbidden', permission: step.permission };
  const author = actorId === review.owner_id || actorId === review.author_id;
  if (step.step === 'approve' && move.outcome === 'approved' && author)
    return { kind: 'rejected', reason: 'approver_is_author' };
  return (
    formRefusal(move) ??
    (await brandguardRefusal(tx, move, review)) ??
    (await freezeRefusal(tx, move, review)) ??
    (await publicationRefusal(tx, move, review))
  );
}

async function accepted(tx: ClientBase, move: CardMove) {
  const key = move.task.task_key ?? '';
  const status = NEXT[`${key}:${move.outcome}`];
  const step = STEPS[key];
  const review = await reviewOf(tx, move);
  if (!status || !step || !review) return;
  const actor = move.caller;
  // Resubmitted rework is reviewed at the draft's newest version.
  const versionNumber = status === 'in_review' ? review.current_version : review.version_number;
  const decided = { review, step: step.step, outcome: move.outcome };
  const reason = move.outcome === REWORK ? reasonOf(move.formData) : null;
  const publishAt = DATED_OUTCOMES.has(move.outcome) ? publishAtOf(move.formData) : null;
  await addStep(tx, actor, { ...decided, reason });
  const moved = await setStatus(tx, review, { status, versionNumber, publishAt });
  await recordReview(tx, actor, { review: moved, action: step.permission });
}

export const reviewHook: TransitionHook = { check, accepted };
