// RequestTransition (ADR-002 §4, PRD §10.2, AT-06): the only way a card moves. A BPM task moves only
// if Flowable completes its user task with the target column's outcome; when the process has no
// path for that outcome the engine refuses, nothing changes and the answer is 409. Accepted and
// rejected attempts are both recorded (task.transition + audit). A task with a user-task form
// (T-115) moves only with `form_data` its pinned form accepts: else 422 and Flowable is not called.
// A card with an unfinished dependency cannot enter a terminal column (T-117). The module that owns
// a BPM card's related record may add its own rules (T-316 content approval) through a hook keyed by
// `related_type`, wired by the composition root: checked before the engine is asked, told after.
// A card whose engine task ended off the board (T-562) does not move (`task_ended`).
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import { formDataSchema, variableTypes } from '@lavin/settings';
import { FlowableError } from '@lavin/workflow-facade';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { hasOpenDependency } from './dependencies.ts';
import { lockColumn, lockTask, toTask, type TaskRow } from './repo.ts';
import type { Task } from './schema.ts';

export interface BpmEngine {
  complete(
    taskId: string,
    variables: Record<string, unknown>,
    types?: Record<string, string>,
  ): Promise<unknown>;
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
  | { kind: 'forbidden'; permission: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'invalid_form'; errors: { path: string; message: string }[] };

/** A BPM card moving to a column with an outcome. */
export interface CardMove {
  task: Pick<TaskRow, 'id' | 'related_id' | 'task_key' | 'process_instance_id'>;
  outcome: string;
  formData: Record<string, unknown>;
  caller: Caller;
}
export type HookRefusal = Exclude<
  TransitionOutcome,
  { kind: 'done' | 'not_found' | 'precondition' }
>;
export interface TransitionHook {
  /** Why the move is refused before the engine is asked, or null. */
  check(tx: PoolClient, move: CardMove): Promise<HookRefusal | null>;
  /** The engine accepted the move; same transaction. */
  accepted(tx: PoolClient, move: CardMove): Promise<void>;
}
export interface TransitionDeps {
  pool: Pool;
  engine: BpmEngine;
  /** By the card's `related_type`. */
  hooks?: Record<string, TransitionHook>;
}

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
    const types = task.form_schema ? variableTypes(task.form_schema) : {};
    await engine.complete(task.flowable_task_id, { ...formData, outcome }, types);
    return null;
  } catch (error) {
    if (refusedByProcess(error)) return 'outcome_not_allowed_by_process';
    throw error; // engine down or other failure: not a business refusal
  }
}

/** Problems of `form_data` against the task's pinned form; empty when valid or the task has none. */
function checkForm(task: TaskRow, formData: Record<string, unknown>) {
  if (task.kind !== 'bpm' || !task.form_schema) return [];
  const parsed = formDataSchema(task.form_schema).safeParse(formData);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => ({
    path: ['form_data', ...issue.path.map(String), ...('keys' in issue ? issue.keys : [])].join(
      '.',
    ),
    message: issue.message,
  }));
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

type Refusal = HookRefusal;
type Column = NonNullable<Awaited<ReturnType<typeof lockColumn>>>;
const refused = (reason: string): Refusal => ({ kind: 'rejected', reason });
type Allowed = { kind: 'allowed'; move: CardMove | null; hook: TransitionHook | null };
interface Attempt {
  deps: TransitionDeps;
  caller: Caller;
  task: TaskRow;
  input: TransitionInput;
}

function hookOf(deps: TransitionDeps, task: TaskRow) {
  const type = task.kind === 'bpm' ? task.related_type : null;
  return (type && deps.hooks?.[type]) || null;
}

/** WIP limits are checked on every column, counting all tasks there, not only visible ones. */
async function wipReached(tx: PoolClient, column: Column, task: TaskRow) {
  if (column.wip_limit === null || column.id === task.column_id) return false;
  const { rows } = await tx.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM task.task WHERE column_id = $1 AND ended_at IS NULL',
    [column.id],
  );
  return (rows[0]?.count ?? 0) >= column.wip_limit;
}

/** Why the move is refused, or `allowed` when the hook and the engine (for BPM tasks) accepted it. */
async function verdict(tx: PoolClient, attempt: Attempt): Promise<Refusal | Allowed> {
  const { deps, task, input } = attempt;
  if (task.ended_at) return refused('task_ended');
  const column = await lockColumn(tx, input.targetColumnId);
  if (column?.board_id !== task.board_id) return refused('column_not_on_board');
  if (await wipReached(tx, column, task)) return refused('wip_limit_reached');
  if (column.is_terminal && (await hasOpenDependency(tx, task.id)))
    return refused('blocked_by_dependency');
  const formData = input.formData ?? {};
  const errors = column.bpm_outcome ? checkForm(task, formData) : [];
  if (errors.length) return { kind: 'invalid_form', errors };
  const hook = column.bpm_outcome ? hookOf(deps, task) : null;
  const move = column.bpm_outcome
    ? { task, outcome: column.bpm_outcome, formData, caller: attempt.caller }
    : null;
  const hookRefusal = hook && move ? await hook.check(tx, move) : null;
  if (hookRefusal) return hookRefusal;
  const reason = await engineVerdict(deps.engine, task, column.bpm_outcome, formData);
  return reason ? refused(reason) : { kind: 'allowed', move, hook };
}

function reasonOf(refusal: Refusal) {
  if (refusal.kind === 'invalid_form') return 'form_invalid';
  if (refusal.kind === 'forbidden') return `not_permitted:${refusal.permission}`;
  return refusal.reason;
}

export async function transitionTask(
  deps: TransitionDeps,
  caller: Caller,
  input: TransitionInput,
): Promise<TransitionOutcome> {
  return transaction(deps.pool, async (tx) => {
    const task = await lockTask(tx, caller.access, input.id);
    if (!task) return { kind: 'not_found' };
    if (task.version !== input.expectedVersion) return { kind: 'precondition' };
    const result = await verdict(tx, { deps, caller, task, input });
    if (result.kind !== 'allowed') {
      const reason = reasonOf(result);
      await record(tx, caller, task, { column: input.targetColumnId, result: 'rejected', reason });
      return result;
    }
    const moved = await accept(tx, caller, task, input.targetColumnId);
    if (result.hook && result.move) await result.hook.accepted(tx, result.move);
    return { kind: 'done', task: moved };
  });
}
