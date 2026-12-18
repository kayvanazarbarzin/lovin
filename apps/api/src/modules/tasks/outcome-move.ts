// Moving a process's open card by outcome (T-323) for modules that decide a step from their own
// screens (the content calendar schedules and moves publications), and closing a card a module
// opened (T-324: the manual publish card once evidence is in). It is the same RequestTransition as
// a drag on the board: the card's board column carrying the outcome (or the board's first terminal
// column) is the target, so the caller's task scope, the owning module's hook, the engine and the
// audit all apply.
import type { Queryable } from '@lavin/events';
import {
  transitionTask,
  type Caller,
  type TransitionDeps,
  type TransitionOutcome,
} from './transition.ts';

export interface OutcomeMove {
  processInstanceId: string;
  /** User task keys the open card may have. */
  taskKeys: string[];
  outcome: string;
  formData: Record<string, unknown>;
}
export type OutcomeMoveResult = TransitionOutcome | { kind: 'no_card' } | { kind: 'no_column' };

/** The newest undecided card (not yet in an outcome column) of the instance, with its target. */
async function openCard(db: Queryable, tenantId: string, move: OutcomeMove) {
  const { rows } = await db.query<{ id: string; version: number; target: string | null }>(
    `SELECT t.id, t.version::int AS version,
            (SELECT c.id FROM task.board_column c
              WHERE c.board_id = t.board_id AND c.bpm_outcome = $4 LIMIT 1) AS target
       FROM task.task t JOIN task.board_column here ON here.id = t.column_id
      WHERE t.tenant_id = $1 AND t.process_instance_id = $2 AND t.task_key = ANY($3)
        AND here.bpm_outcome IS NULL AND t.ended_at IS NULL
      ORDER BY t.created_at DESC LIMIT 1`,
    [tenantId, move.processInstanceId, move.taskKeys, move.outcome],
  );
  return rows[0];
}

export async function moveOpenCard(
  deps: TransitionDeps,
  caller: Caller,
  move: OutcomeMove,
): Promise<OutcomeMoveResult> {
  const card = await openCard(deps.pool, caller.access.tenantId, move);
  if (!card) return { kind: 'no_card' };
  if (!card.target) return { kind: 'no_column' };
  return transitionTask(deps, caller, {
    id: card.id,
    targetColumnId: card.target,
    expectedVersion: card.version,
    formData: move.formData,
  });
}

/** Moves an open card into the first terminal column of its board. */
export async function closeCard(
  deps: TransitionDeps,
  caller: Caller,
  taskId: string,
): Promise<OutcomeMoveResult> {
  const { rows } = await deps.pool.query<{ version: number; target: string | null }>(
    `SELECT t.version::int AS version,
            (SELECT c.id FROM task.board_column c WHERE c.board_id = t.board_id AND c.is_terminal
              ORDER BY c.position LIMIT 1) AS target
       FROM task.task t JOIN task.board_column here ON here.id = t.column_id
      WHERE t.tenant_id = $1 AND t.id = $2 AND NOT here.is_terminal AND t.ended_at IS NULL`,
    [caller.access.tenantId, taskId],
  );
  const card = rows[0];
  if (!card) return { kind: 'no_card' };
  if (!card.target) return { kind: 'no_column' };
  return transitionTask(deps, caller, {
    id: taskId,
    targetColumnId: card.target,
    expectedVersion: card.version,
  });
}
