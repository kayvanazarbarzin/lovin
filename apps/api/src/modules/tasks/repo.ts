// task.* reads and writes. Every read of a task goes through scopeFilter (team, assignee, owner).
import { scopeFilter, type Access } from '@lavin/authz';
import type { TaskForm } from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';
import type { Task } from './schema.ts';

type Database = Pick<Pool, 'query'>;
const COLUMNS = {
  tenant: 't.tenant_id',
  team: 't.team_id',
  assignee: 't.assignee_id',
  owner: 't.owner_id',
};

export interface TaskRow {
  id: string;
  board_id: string;
  column_id: string;
  kind: 'standalone' | 'bpm';
  flowable_task_id: string | null;
  title: string;
  priority: number;
  due_at: Date | null;
  sla_due_at: Date | null;
  assignee_id: string | null;
  related_type: string | null;
  related_id: string | null;
  form_schema: TaskForm | null;
  version: number;
}

const SELECT = `SELECT t.id, t.board_id, t.column_id, t.kind, t.flowable_task_id, t.title, t.priority, t.due_at,
  t.sla_due_at, t.assignee_id, t.related_type, t.related_id, t.form_schema, t.version::int AS version FROM task.task t`;

export function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    column_id: row.column_id,
    priority: row.priority,
    due_at: row.due_at?.toISOString() ?? null,
    sla_due_at: row.sla_due_at?.toISOString() ?? null,
    assignee_id: row.assignee_id,
    ...(row.related_type && row.related_id
      ? { related: { type: row.related_type, id: row.related_id } }
      : {}),
    ...(row.form_schema ? { form: row.form_schema } : {}),
    version: row.version,
  };
}

export async function boardWithTasks(db: Database, access: Access, boardId: string) {
  const board = await db.query<{ id: string; name: string }>(
    'SELECT id, name FROM task.board WHERE id = $1 AND tenant_id = $2',
    [boardId, access.tenantId],
  );
  if (!board.rows[0]) return null;
  const columns = await db.query<{ id: string; name: string; wip_limit: number | null }>(
    'SELECT id, name, wip_limit FROM task.board_column WHERE board_id = $1 ORDER BY position',
    [boardId],
  );
  const scope = scopeFilter(access, 'tasks.task.view', { columns: COLUMNS, firstParameter: 2 });
  const tasks = await db.query<TaskRow>(
    `${SELECT} WHERE t.board_id = $1 AND ${scope.text} ORDER BY t.position, t.created_at`,
    [boardId, ...scope.values],
  );
  return {
    ...board.rows[0],
    columns: columns.rows.map((column) => ({
      ...column,
      tasks: tasks.rows.filter((row) => row.column_id === column.id).map(toTask),
    })),
  };
}

/** The task row locked for a transition, or null when missing or outside the caller's scope. */
export async function lockTask(tx: PoolClient, access: Access, id: string) {
  const scope = scopeFilter(access, 'tasks.task.transition', {
    columns: COLUMNS,
    firstParameter: 2,
  });
  const { rows } = await tx.query<TaskRow>(
    `${SELECT} WHERE t.id = $1 AND ${scope.text} FOR UPDATE OF t`,
    [id, ...scope.values],
  );
  return rows[0] ?? null;
}

export async function visibleTask(db: Database, access: Access, id: string) {
  const scope = scopeFilter(access, 'tasks.task.view', { columns: COLUMNS, firstParameter: 2 });
  const { rows } = await db.query<TaskRow>(`${SELECT} WHERE t.id = $1 AND ${scope.text}`, [
    id,
    ...scope.values,
  ]);
  return rows[0] ?? null;
}

export async function columnOf(tx: PoolClient, id: string) {
  const { rows } = await tx.query<{ id: string; board_id: string; bpm_outcome: string | null }>(
    'SELECT id, board_id, bpm_outcome FROM task.board_column WHERE id = $1',
    [id],
  );
  return rows[0] ?? null;
}
