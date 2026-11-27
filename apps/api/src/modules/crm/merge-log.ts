// One Lavin transaction per merge step, after the Corteza writes: task links, the merge record's
// status, the audit row and the event. Ids only: no field values (personal data) leave Corteza.
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { PoolClient, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import type { TaskLink } from '../tasks/index.ts';

export interface StepContext {
  access: Access;
  correlationId: string;
}

export interface MergeStep {
  mergeId: string;
  step: 'merge' | 'rollback';
  /** Moves task links; returns the original links of a merge, nothing for a rollback. */
  relink: (tx: PoolClient) => Promise<TaskLink[]>;
}

const STEPS = {
  merge: { action: 'crm.lead.merge', event: 'lead.merged.v1', status: 'merged' },
  rollback: {
    action: 'crm.lead.merge_rollback',
    event: 'lead.merge_rolled_back.v1',
    status: 'rolled_back',
  },
} as const;

async function updateMerge(
  tx: PoolClient,
  context: StepContext,
  step: MergeStep,
  moved: TaskLink[],
) {
  const { rows } = await tx.query<{ kept_record_id: string; merged_record_ids: string[] }>(
    `UPDATE sale.lead_merge SET status = $3, version = version + 1,
       moved_links = CASE WHEN $3 = 'merged' THEN $4::jsonb ELSE moved_links END,
       rolled_back_by = CASE WHEN $3 = 'rolled_back' THEN $5::uuid END,
       rolled_back_at = CASE WHEN $3 = 'rolled_back' THEN now() END
     WHERE tenant_id = $1 AND id = $2 AND status <> 'rolled_back'
     RETURNING kept_record_id, merged_record_ids`,
    [
      context.access.tenantId,
      step.mergeId,
      STEPS[step.step].status,
      JSON.stringify(moved),
      context.access.userId,
    ],
  );
  if (!rows[0]) throw new Error('merge already rolled back');
  return rows[0];
}

export async function recordMergeStep(pool: Pool, context: StepContext, step: MergeStep) {
  const { access, correlationId } = context;
  const { action, event } = STEPS[step.step];
  await transaction(pool, async (tx) => {
    const moved = await step.relink(tx);
    const merge = await updateMerge(tx, context, step, moved);
    const details = {
      merge_id: step.mergeId,
      kept_record_id: merge.kept_record_id,
      merged_record_ids: merge.merged_record_ids,
      moved_tasks: moved.length,
    };
    await writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: 'user',
      actor_id: access.userId ?? '',
      action,
      entity_type: 'lead',
      entity_id: step.mergeId,
      changes: details,
      outcome: 'success',
      correlation_id: correlationId,
    });
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: access.tenantId,
        event_type: event,
        schema_version: 1,
        aggregate_type: 'lead_merge',
        aggregate_id: step.mergeId,
        aggregate_version: step.step === 'merge' ? 2 : 3,
        correlation_id: correlationId,
        actor: { type: 'user', id: access.userId ?? '' },
        payload: details,
      }),
    );
  });
}
