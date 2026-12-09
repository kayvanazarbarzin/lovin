// Campaign approval and run stages (PRD MKT-005, T-325). A submission starts one BPM-CAMPAIGN-01
// run (campaign-starter.ts); `mktg.campaign.status` mirrors the process stage: in_review →
// in_approval → scheduled → running → completed, or changes_requested (rework by the owner, back
// to in_review or withdrawn to draft), rejected or cancelled. Every decision is an append-only step
// with its actor (none for the process's timers) and reason. Each stage change writes an audit row
// and `marketing.campaign.updated.v1`.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { eventPayload, findCampaign, RETURNING, type CampaignRow } from './campaigns.ts';
import { EDIT, recordChange, recordSystemChange, type Actor } from './records.ts';

export const CAMPAIGN_PROCESS = 'BPM-CAMPAIGN-01';
/** `related_type` of the process's cards. */
export const CAMPAIGN_CARD = 'marketing_campaign';
export const CAMPAIGN_UPDATED = 'marketing.campaign.updated.v1';
export const APPROVE = 'marketing.campaign.approve';
export const PUBLISH = 'marketing.campaign.publish';
/** Stages a new submission may start from. */
const SUBMITTABLE = ['draft', 'rejected'];

export type CampaignStep =
  'submit' | 'review' | 'approve' | 'revise' | 'scheduled' | 'running' | 'start' | 'finish';

export interface StepRow {
  step: CampaignStep;
  outcome: string;
  reason: string | null;
  actor_id: string | null;
  created_at: Date;
}

export async function addStep(
  tx: ClientBase,
  input: {
    tenantId: string;
    campaignId: string;
    step: CampaignStep;
    outcome: string;
    reason?: string | null;
    actorId: string | null;
  },
) {
  await tx.query(
    `INSERT INTO mktg.campaign_step (tenant_id, campaign_id, step, outcome, reason, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      input.tenantId,
      input.campaignId,
      input.step,
      input.outcome,
      input.reason ?? null,
      input.actorId,
    ],
  );
}

export async function listSteps(db: Queryable, campaignId: string) {
  const { rows } = await db.query<StepRow>(
    `SELECT s.step, s.outcome, s.reason, s.actor_id, s.created_at FROM mktg.campaign_step s
      WHERE s.campaign_id = $1 ORDER BY s.created_at, s.id`,
    [campaignId],
  );
  return rows;
}

export interface StageChange {
  status: string;
  /** Who sent the plan to review (also becomes one of its authors). */
  submittedBy?: string;
  approvedBy?: string;
  /** A new submission: the previous run's engine instance and approver are dropped. */
  newRun?: boolean;
}

/** Moves a locked campaign to a stage. */
export async function setStage(tx: ClientBase, id: string, change: StageChange) {
  const { rows } = await tx.query<CampaignRow>(
    `UPDATE mktg.campaign AS x SET status = $2,
            submitted_by = COALESCE($3, x.submitted_by),
            author_ids = CASE WHEN $3::uuid IS NULL OR $3::uuid = ANY (x.author_ids)
                              THEN x.author_ids ELSE array_append(x.author_ids, $3::uuid) END,
            approved_by = CASE WHEN $5 THEN NULL ELSE COALESCE($4, x.approved_by) END,
            process_instance_id = CASE WHEN $5 THEN NULL ELSE x.process_instance_id END,
            version = x.version + 1, updated_at = now()
      WHERE x.id = $1 RETURNING ${RETURNING}`,
    [id, change.status, change.submittedBy ?? null, change.approvedBy ?? null, !!change.newRun],
  );
  const row = rows[0];
  if (!row) throw new Error('campaign not updated');
  return row;
}

/** Audit (action = the permission used, or the process step) + `marketing.campaign.updated.v1`. */
export async function recordStage(
  tx: ClientBase,
  row: CampaignRow,
  by: { actor: Actor; action: string } | { actor: null; action: string; tenantId: string },
) {
  const change = {
    entity: 'campaign' as const,
    kind: 'updated' as const,
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { status: row.status },
    action: by.action,
  };
  if (by.actor) return recordChange(tx, by.actor, change);
  return recordSystemChange(tx, { ...change, tenantId: by.tenantId, actorId: 'campaign-process' });
}

export type SubmitResult =
  | { kind: 'submitted'; row: CampaignRow }
  | { kind: 'missing' }
  | { kind: 'stale' }
  | { kind: 'not_draft' };

/** Sends a draft (or rejected) campaign to review; the starter starts the engine instance. */
export async function submitCampaign(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number },
): Promise<SubmitResult> {
  const lookup = { id: input.id, permission: EDIT, lock: true };
  const current = await findCampaign(tx, actor.access, lookup);
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  if (!SUBMITTABLE.includes(current.status)) return { kind: 'not_draft' };
  const change = { status: 'in_review', submittedBy: actor.actorId, newRun: true };
  const row = await setStage(tx, current.id, change);
  const step = { step: 'submit', outcome: 'submitted', actorId: actor.actorId } as const;
  await addStep(tx, { tenantId: actor.access.tenantId, campaignId: row.id, ...step });
  await recordStage(tx, row, { actor, action: EDIT });
  return { kind: 'submitted', row };
}
