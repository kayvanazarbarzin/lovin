// Rules on BPM-AI-CHANGE-01 cards (T-407), run by the task transition in the move's transaction
// (hook for `related_type = ai_release`). Before the engine is asked: the card must belong to the
// release's process and current status (else 409 `release_closed`); the AI owner's decision needs
// `eval.release.approve` and may not come from the proposer or the candidate's author (409
// `approver_is_author`); the monitoring card (check now, roll back) needs `ai.prompt.publish`; a
// rejection or a rollback needs a reason (422). After the engine accepted: the decision is stored
// with audit + event; the rollback itself is the process's service task.
import { hasPermission } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import type { CardMove, HookRefusal, TransitionHook } from '../tasks/index.ts';
import { recordRelease, updateRelease, type ReleasePatch } from './release-repo.ts';

export const APPROVE_RELEASE = 'eval.release.approve';
const PUBLISH = 'ai.prompt.publish';
const STEPS: Record<string, { permission: string; status: string }> = {
  approve: { permission: APPROVE_RELEASE, status: 'awaiting_approval' },
  monitor: { permission: PUBLISH, status: 'staged' },
};
const REASONED: ReadonlySet<string> = new Set(['rejected', 'rolled_back']);
const REASON_MAX = 2000;

async function releaseOf(tx: ClientBase, move: CardMove) {
  const { rows } = await tx.query<{ id: string; status: string; authored: boolean }>(
    `SELECT r.id, r.status, r.proposed_by::text = $4 OR v.created_by::text = $4 AS authored
       FROM aiml.prompt_release r JOIN aiml.prompt_version v ON v.id = r.candidate_id
      WHERE r.process_instance_id = $1 AND r.tenant_id = $2 AND r.id::text = $3
      FOR UPDATE OF r`,
    [
      move.task.process_instance_id,
      move.caller.access.tenantId,
      move.task.related_id,
      move.caller.actorId,
    ],
  );
  return rows[0];
}

function reasonOf(formData: Record<string, unknown>) {
  const value = formData['reason'];
  const text = typeof value === 'string' ? normalizePersian(value).trim() : '';
  return text.length > 0 && text.length <= REASON_MAX ? text : null;
}

async function check(tx: ClientBase, move: CardMove): Promise<HookRefusal | null> {
  const step = STEPS[move.task.task_key ?? ''];
  const release = step ? await releaseOf(tx, move) : undefined;
  if (!step || release?.status !== step.status)
    return { kind: 'rejected', reason: 'release_closed' };
  if (!hasPermission(move.caller.access, step.permission))
    return { kind: 'forbidden', permission: step.permission };
  if (move.task.task_key === 'approve' && move.outcome === 'approved' && release.authored)
    return { kind: 'rejected', reason: 'approver_is_author' };
  if (REASONED.has(move.outcome) && !reasonOf(move.formData))
    return {
      kind: 'invalid_form',
      errors: [{ path: 'form_data.reason', message: `required, 1–${REASON_MAX} characters` }],
    };
  return null;
}

const DECISIONS: Record<string, { action: string; patch: (move: CardMove) => ReleasePatch }> = {
  'approve:approved': {
    action: 'ai.release.approve',
    patch: (move) => ({ status: 'approved', approved_by: move.caller.actorId }),
  },
  'approve:rejected': {
    action: 'ai.release.reject',
    patch: (move) => ({ status: 'rejected', reason: reasonOf(move.formData) }),
  },
  'monitor:rolled_back': {
    action: 'ai.release.rollback_request',
    patch: (move) => ({ reason: reasonOf(move.formData) }),
  },
};

async function accepted(tx: ClientBase, move: CardMove) {
  const decision = DECISIONS[`${move.task.task_key ?? ''}:${move.outcome}`];
  const release = decision ? await releaseOf(tx, move) : undefined;
  if (!decision || !release) return;
  const row = await updateRelease(tx, release.id, decision.patch(move));
  const { actorId, correlationId } = move.caller;
  const actor = { type: 'user', id: actorId, correlationId } as const;
  await recordRelease(tx, actor, { row, action: decision.action });
}

export const releaseHook: TransitionHook = { check, accepted };
