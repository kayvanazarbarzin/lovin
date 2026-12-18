// Overdue work of the dashboard (T-330): open tasks (not in a terminal column, not ended by the
// engine — T-562) whose due time or SLA due time has passed, per assignee, within the caller's
// dashboard scope over the task's unit, team, assignee and owner (optionally one team). Counted as
// of now, whatever the period.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import type { Filters } from './filters.ts';
import { DASHBOARD } from './options.ts';

export async function overdueTasks(pool: Pool, access: Access, filters: Filters) {
  const scope = scopeFilter(access, DASHBOARD, {
    columns: {
      tenant: 't.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 't.team_id',
      assignee: 't.assignee_id',
      owner: 't.owner_id',
    },
    firstParameter: 3,
  });
  const { rows } = await pool.query<{ assignee_id: string | null; overdue: number }>(
    `SELECT t.assignee_id, count(*)::int AS overdue
       FROM task.task t JOIN task.board_column c ON c.id = t.column_id
      WHERE t.tenant_id = $1 AND NOT c.is_terminal AND t.ended_at IS NULL
        AND least(t.due_at, t.sla_due_at) < now()
        AND ($2::uuid IS NULL OR t.team_id = $2) AND ${scope.text}
      GROUP BY 1`,
    [access.tenantId, filters.teamId, ...scope.values],
  );
  return rows;
}
