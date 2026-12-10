// Run controls (T-405, PRD EVL-004): pause and cancel (`eval.run.cancel`) stop new items — an item
// already being worked on finishes and is kept; resume and retry (`eval.run.start`) let the
// eval-service continue. Retry re-queues only the failed items of a completed run, in a new round
// (earlier judgements stay). Any other status → 409 INVALID_TRANSITION.
import type { ClientBase } from 'pg';
import type { Actor } from './changes.ts';
import { CANCEL, findRun, recordRunChange, START, type RunRow } from './runs.ts';

export const RUN_ACTIONS = {
  pause: { permission: CANCEL, from: ['queued', 'running'] },
  cancel: { permission: CANCEL, from: ['queued', 'running', 'paused'] },
  resume: { permission: START, from: ['paused'] },
  retry: { permission: START, from: ['completed'] },
} as const;
export type RunAction = keyof typeof RUN_ACTIONS;

const NEXT_STATUS = `CASE $2::text
    WHEN 'pause' THEN 'paused'
    WHEN 'cancel' THEN 'cancelled'
    WHEN 'resume' THEN CASE WHEN started_at IS NULL THEN 'queued' ELSE 'running' END
    ELSE 'queued' END`;

async function requeueFailed(tx: ClientBase, runId: string) {
  const { rowCount } = await tx.query(
    `UPDATE eval.run_item SET status = 'queued', round = round + 1, attempt = 0, answer = NULL,
            checks = NULL, outcome = NULL, score = NULL, critical = '{}', error_code = NULL,
            tokens = 0, latency_ms = NULL, finished_at = NULL
      WHERE run_id = $1 AND status = 'failed'`,
    [runId],
  );
  return rowCount ?? 0;
}

export type ActionResult =
  | { run: RunRow }
  | { status: 404 | 409; code: 'NOT_FOUND' | 'INVALID_TRANSITION' | 'NOTHING_TO_RETRY' };

export async function applyRunAction(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; action: RunAction },
): Promise<ActionResult> {
  const rule = RUN_ACTIONS[input.action];
  const found = await findRun(tx, actor.access, {
    id: input.id,
    permission: rule.permission,
    lock: true,
  });
  if (!found) return { status: 404, code: 'NOT_FOUND' };
  if (!(rule.from as readonly string[]).includes(found.status))
    return { status: 409, code: 'INVALID_TRANSITION' };
  const retried = input.action === 'retry' ? await requeueFailed(tx, found.id) : 0;
  if (input.action === 'retry' && retried === 0) return { status: 409, code: 'NOTHING_TO_RETRY' };
  await tx.query(
    `UPDATE eval.run SET status = ${NEXT_STATUS}, version = version + 1, updated_at = now(),
            finished_at = CASE WHEN $2::text = 'cancel' THEN now() END,
            -- a retry is a new working period for the wall-time budget
            started_at = CASE WHEN $2::text = 'retry' THEN NULL ELSE started_at END
      WHERE id = $1`,
    [found.id, input.action],
  );
  const run = await findRun(tx, actor.access, { id: found.id, permission: rule.permission });
  if (!run) throw new Error('run not readable after a change');
  const changes = input.action === 'retry' ? { retried_items: retried } : {};
  await recordRunChange(tx, actor, { run, action: rule.permission, changes });
  return { run };
}
