// task.* reads and writes. Every read of a task goes through scopeFilter (business unit, team, assignee, owner).
import { scopeFilter, type Access } from '@lavin/authz';
import { formIn, type LabelLocale, type TaskForm } from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';
import type { Task } from './schema.ts';

type Database = Pick<Pool, 'query'>;
export const SCOPE_COLUMNS = {
  tenant: 't.tenant_id',
  businessUnit: 't.business_unit_id',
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
  team_id: string | null;
  related_type: string | null;
  related_id: string | null;
  task_key: string | null;
  process_instance_id: string | null;
  form_schema: TaskForm | null;
  ended_at: Date | null;
  end_reason: 'completed' | 'cancelled' | null;
  version: number;
}

export const TASK_SELECT = `SELECT t.id, t.board_id, t.column_id, t.kind, t.flowable_task_id, t.title, t.priority, t.due_at,
  t.sla_due_at, t.assignee_id, t.team_id, t.related_type, t.related_id, t.task_key, t.process_instance_id, t.form_schema,
  t.ended_at, t.end_reason, t.version::int AS version
  FROM task.task t`;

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
    team_id: row.team_id,
    ...(row.related_type && row.related_id
      ? { related: { type: row.related_type, id: row.related_id } }
      : {}),
    ...(row.form_schema ? { form: row.form_schema } : {}),
    ...(row.ended_at && row.end_reason
      ? { ended_at: row.ended_at.toISOString(), end_reason: row.end_reason }
      : {}),
    version: row.version,
  };
}

/** The card with its pinned form's titles in `locale`, Persian where none is set (T-352). */
export function taskIn(task: Task, locale: LabelLocale): Task {
  return task.form ? { ...task, form: formIn(task.form, locale) } : task;
}

export type Swimlane = 'team' | 'campaign' | 'account' | 'assignee' | 'none';

/** Boards of the caller's tenant (cards on them are still scope-filtered). */
export async function listBoards(db: Database, access: Access) {
  const { rows } = await db.query<{ id: string; key: string; name: string }>(
    'SELECT id, key, name FROM task.board WHERE tenant_id = $1 ORDER BY name',
    [access.tenantId],
  );
  return rows;
}

/** Names of the teams and assignees of the visible cards, for swimlane headings. */
async function laneNames(db: Database, tenantId: string, rows: TaskRow[]) {
  const teams = [...new Set(rows.map((row) => row.team_id).filter(Boolean))];
  const people = [...new Set(rows.map((row) => row.assignee_id).filter(Boolean))];
  if (!teams.length && !people.length) return {};
  const { rows: names } = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM orgs.team WHERE tenant_id = $1 AND id = ANY($2::uuid[])
     UNION ALL
     SELECT id, display_name FROM orgs.user_profile WHERE tenant_id = $1 AND id = ANY($3::uuid[])`,
    [tenantId, teams, people],
  );
  return Object.fromEntries(names.map((row) => [row.id, row.name]));
}

interface ColumnRow {
  id: string;
  name: string;
  wip_limit: number | null;
  outcome: string | null;
}

export async function boardWithTasks(
  db: Database,
  access: Access,
  boardId: string,
  locale: LabelLocale,
) {
  const board = await db.query<{ id: string; name: string; swimlane_by: Swimlane | null }>(
    'SELECT id, name, swimlane_by FROM task.board WHERE id = $1 AND tenant_id = $2',
    [boardId, access.tenantId],
  );
  const found = board.rows[0];
  if (!found) return null;
  const columns = await db.query<ColumnRow>(
    'SELECT id, name, wip_limit, bpm_outcome AS outcome FROM task.board_column WHERE board_id = $1 ORDER BY position',
    [boardId],
  );
  const scope = scopeFilter(access, 'tasks.task.view', {
    columns: SCOPE_COLUMNS,
    firstParameter: 2,
  });
  const tasks = await db.query<TaskRow>(
    `${TASK_SELECT} WHERE t.board_id = $1 AND t.ended_at IS NULL AND ${scope.text}
      ORDER BY t.position, t.created_at`,
    [boardId, ...scope.values],
  );
  return {
    ...found,
    swimlane_by: found.swimlane_by ?? 'none',
    lane_names: await laneNames(db, access.tenantId, tasks.rows),
    columns: columns.rows.map((column) => ({
      ...column,
      tasks: tasks.rows
        .filter((row) => row.column_id === column.id)
        .map((row) => taskIn(toTask(row), locale)),
    })),
  };
}

/** The task when it is inside the caller's scope for `permission`, else null; `lock` = FOR UPDATE. */
export async function scopedTask(
  db: Database,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = scopeFilter(access, input.permission, {
    columns: SCOPE_COLUMNS,
    firstParameter: 2,
  });
  const { rows } = await db.query<TaskRow>(
    `${TASK_SELECT} WHERE t.id = $1 AND ${scope.text}${input.lock ? ' FOR UPDATE OF t' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0] ?? null;
}

/** The task row locked for a transition, or null when missing or outside the caller's scope. */
export function lockTask(tx: PoolClient, access: Access, id: string) {
  return scopedTask(tx, access, { id, permission: 'tasks.task.transition', lock: true });
}

export function visibleTask(db: Database, access: Access, id: string) {
  return scopedTask(db, access, { id, permission: 'tasks.task.view' });
}

/** The target column, locked so concurrent moves see each other's WIP count. */
export async function lockColumn(tx: PoolClient, id: string) {
  const { rows } = await tx.query<{
    id: string;
    board_id: string;
    bpm_outcome: string | null;
    wip_limit: number | null;
    is_terminal: boolean;
  }>(
    'SELECT id, board_id, bpm_outcome, wip_limit, is_terminal FROM task.board_column WHERE id = $1 FOR UPDATE',
    [id],
  );
  return rows[0] ?? null;
}
