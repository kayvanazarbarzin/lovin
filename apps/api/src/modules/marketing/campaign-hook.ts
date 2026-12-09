// Marketing rules on BPM-CAMPAIGN-01 cards (T-325), run by the task transition in the move's
// transaction (hook for `related_type = marketing_campaign`). Before the engine is asked: the card
// must belong to the campaign's current run and stage (else 409 `campaign_closed`), the caller
// needs the step's permission on the campaign (review and brand/legal approval: approve; rework:
// edit; start, end or cancel: publish), the approver may not be the campaign's owner nor anyone
// who changed or sent the plan (409 `approver_is_author`), and a rework request, a rejection or a
// cancellation needs a reason (422). After the engine accepted: the decision becomes a step and the
// campaign moves to the next stage (a resubmission records its sender); starting and ending are
// the process's own service tasks (campaign-stage.ts).
import { normalizePersian } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import type { CardMove, HookRefusal, TransitionHook } from '../tasks/index.ts';
import {
  addStep,
  APPROVE,
  PUBLISH,
  recordStage,
  setStage,
  type CampaignStep,
} from './campaign-review.ts';
import { findCampaign } from './campaigns.ts';
import { EDIT } from './records.ts';

const STEPS: Record<string, { step: CampaignStep; permission: string; status: string }> = {
  review: { step: 'review', permission: APPROVE, status: 'in_review' },
  approve: { step: 'approve', permission: APPROVE, status: 'in_approval' },
  revise: { step: 'revise', permission: EDIT, status: 'changes_requested' },
  scheduled: { step: 'scheduled', permission: PUBLISH, status: 'scheduled' },
  running: { step: 'running', permission: PUBLISH, status: 'running' },
};
/** `<task key>:<outcome>` → stage once the engine completed the task. */
const NEXT: Record<string, string> = {
  'review:reviewed': 'in_approval',
  'review:changes_requested': 'changes_requested',
  'approve:approved': 'scheduled',
  'approve:changes_requested': 'changes_requested',
  'approve:rejected': 'rejected',
  'revise:resubmitted': 'in_review',
  'revise:withdrawn': 'draft',
  'scheduled:cancelled': 'cancelled',
  'running:cancelled': 'cancelled',
};
/** The stage's person: the approver, or who resubmitted the plan. */
const PERSON_OF: Record<string, 'approvedBy' | 'submittedBy'> = {
  scheduled: 'approvedBy',
  in_review: 'submittedBy',
};
const REASONED: ReadonlySet<string> = new Set(['changes_requested', 'rejected', 'cancelled']);
const REASON_MAX = 2000;

interface Context {
  id: string;
  status: string;
  /** The mover is the owner or changed or sent the plan. */
  authored: boolean;
}

/** The campaign whose current engine instance the card belongs to, locked. */
async function campaignOf(tx: ClientBase, move: CardMove) {
  const { rows } = await tx.query<Context>(
    `SELECT id, status,
            owner_id::text = $4 OR submitted_by::text = $4 OR $4 = ANY (author_ids::text[])
              AS authored
       FROM mktg.campaign
      WHERE process_instance_id = $1 AND tenant_id = $2 AND id::text = $3 FOR UPDATE`,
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
  const campaign = step ? await campaignOf(tx, move) : undefined;
  if (!step || campaign?.status !== step.status)
    return { kind: 'rejected', reason: 'campaign_closed' };
  const { access } = move.caller;
  const lookup = { id: campaign.id, permission: step.permission };
  if (!(await findCampaign(tx, access, lookup)))
    return { kind: 'forbidden', permission: step.permission };
  if (step.step === 'approve' && move.outcome === 'approved' && campaign.authored)
    return { kind: 'rejected', reason: 'approver_is_author' };
  if (REASONED.has(move.outcome) && !reasonOf(move.formData))
    return {
      kind: 'invalid_form',
      errors: [{ path: 'form_data.reason', message: `required, 1–${REASON_MAX} characters` }],
    };
  return null;
}

async function accepted(tx: ClientBase, move: CardMove) {
  const key = move.task.task_key ?? '';
  const step = STEPS[key];
  const campaign = await campaignOf(tx, move);
  if (!step || !campaign) return;
  const actor = move.caller;
  await addStep(tx, {
    tenantId: actor.access.tenantId,
    campaignId: campaign.id,
    step: step.step,
    outcome: move.outcome,
    reason: REASONED.has(move.outcome) ? reasonOf(move.formData) : null,
    actorId: actor.actorId,
  });
  const status = NEXT[`${key}:${move.outcome}`];
  if (!status) return;
  const field = PERSON_OF[status];
  const person = field ? { [field]: actor.actorId } : {};
  const row = await setStage(tx, campaign.id, { status, ...person });
  await recordStage(tx, row, { actor, action: step.permission });
}

export const campaignHook: TransitionHook = { check, accepted };
