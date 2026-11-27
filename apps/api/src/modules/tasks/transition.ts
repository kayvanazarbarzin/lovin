// RequestTransition (ADR-002 §4, PRD §10.2, AT-06): the only way a card moves. A BPM task moves only
// if Flowable completes its user task with the target column's outcome; when the process has no
// path for that outcome the engine refuses, nothing changes and the answer is 409. Accepted and
// rejected attempts are both recorded (task.transition + audit).
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import { FlowableError } from '@lavin/workflow-facade';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { columnOf, lockTask, toTask, type TaskRow } from './repo.ts';
import type { Task } from './schema.ts';

export interface BpmEngine {
  complete(taskId: string, variables: Record<string, unknown>): Promise<unknown>;
}
export interface Caller {
  access: Access;
  actorId: string;
  correlationId: string;
}
export interface TransitionInput {
  id: string;
  targetColumnId: string;
  expectedVersion: number;
  formData?: Record<string, unknown>;
}
export type TransitionOutcome =
  | { kind: 'done'; task: Task }
  | { kind: 'not_found' }
  | { kind: 'precondition' }
  | { kind: 'rejected'; reason: string };

async function record(
  tx: PoolClient,
  caller: Caller,
  task: TaskRow,
  to: { column: string; result: 'accepted' | 'rejected'; reason?: string },
) {
  await tx.query(
    `INSERT INTO task.transition (task_id, from_column, to_column, actor_id, result, reason, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      task.id,
      task.column_id,
      to.column,
      caller.actorId,
      to.result,
      to.reason ?? null,
      caller.correlationId,
    ],
  );
  await writeAudit(tx, {
    tenant_id: caller.access.tenantId,
    actor_type: 'user',
    actor_id: caller.actorId,
    action: 'tasks.task.transition',
    entity_type: 'task',
    entity_id: task.id,
    changes: { status: to.result === 'accepted' ? 'applied' : 'rejected', version: task.version },
    outcome: to.result === 'accepted' ? 'success' : 'denied',
    correlation_id: caller.correlationId,
  });
}

/** Flowable answers 4xx, or 500 with this message, when no sequence flow accepts the outcome. */
function refusedByProcess(error: unknown): boolean {
  if (!(error instanceof FlowableError)) return false;
  return error.status < 500 || /No outgoing sequence flow/i.test(error.message);
}

/** Asks Flowable to complete the user task with the column's outcome; null = accepted. */
async function engineVerdict(
  engine: BpmEngine,
  task: TaskRow,
  outcome: string | null,
  formData: Record<string, unknown>,
) {
  if (task.kind !== 'bpm') return null;
  if (!outcome || !task.flowable_task_id) return 'no_outcome_for_column';
  try {
    await engine.complete(task.flowable_task_id, { ...formData, outcome });
    return null;
  } catch (error) {
    if (refusedByProcess(error)) return 'outcome_not_allowed_by_process';
    throw error; // engine down or other failure: not a business refusal
  }
}

async function accept(
  tx: PoolClient,
  caller: Caller,
  task: TaskRow,
  columnId: string,
): Promise<Task> {
  const { rows } = await tx.query<{ version: number }>(
    'UPDATE task.task SET column_id = $2, version = version + 1, updated_at = now() WHERE id = $1 RETURNING version::int AS version',
    [task.id, columnId],
  );
  const moved = { ...task, column_id: columnId, version: rows[0]?.version ?? task.version + 1 };
  await record(tx, caller, task, { column: columnId, result: 'accepted' });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: caller.access.tenantId,
      event_type: 'task.transitioned.v1',
      schema_version: 1,
      aggregate_type: 'task',
      aggregate_id: task.id,
      aggregate_version: moved.version,
      correlation_id: caller.correlationId,
      actor: { type: 'user', id: caller.actorId },
      payload: {
        board_id: task.board_id,
        from_column_id: task.column_id,
        to_column_id: columnId,
        title: task.title,
      },
    }),
  );
  return toTask(moved);
}

export async function transitionTask(
  deps: { pool: Pool; engine: BpmEngine },
  caller: Caller,
  input: TransitionInput,
): Promise<TransitionOutcome> {
  return transaction(deps.pool, async (tx) => {
    const task = await lockTask(tx, caller.access, input.id);
    if (!task) return { kind: 'not_found' };
    if (task.version !== input.expectedVersion) return { kind: 'precondition' };
    const column = await columnOf(tx, input.targetColumnId);
    const reason =
      !column || column.board_id !== task.board_id
        ? 'column_not_on_board'
        : await engineVerdict(deps.engine, task, column.bpm_outcome, input.formData ?? {});
    if (reason) {
      await record(tx, caller, task, { column: input.targetColumnId, result: 'rejected', reason });
      return { kind: 'rejected', reason };
    }
    return { kind: 'done', task: await accept(tx, caller, task, input.targetColumnId) };
  });
}
