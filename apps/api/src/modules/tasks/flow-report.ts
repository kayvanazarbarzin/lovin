// GET /reports/tasks/flow (T-119): lead and cycle time of one board, per team and time per column,
// over the cards the caller may view (scopeFilter on tasks.task.view). Only accepted transitions
// count. A card is finished when it sits in a terminal column; its done instant is its last
// accepted entry into that column, and it is counted when that instant falls in [from, to).
// Lead time = created → done. Cycle time = first move out of the board's first column → done
// (created → done when the card never sat in the first column). Column time = stays in each
// non-terminal column that ended in [from, to). Cards the engine ended off the board (T-562) are left out.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { SCOPE_COLUMNS } from './repo.ts';

const DEFAULT_PERIOD_DAYS = 30;

const stats = z.object({
  avg_seconds: z.number(),
  p50_seconds: z.number(),
  p85_seconds: z.number(),
});
const flowQuery = z.object({
  board_id: z.guid(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
const flowReport = z.object({
  board_id: z.guid(),
  from: z.string(),
  to: z.string(),
  completed: z.number().int(),
  lead_time: stats.nullable(),
  cycle_time: stats.nullable(),
  by_team: z.array(
    z.object({
      team_id: z.guid().nullable(),
      team_name: z.string().nullable(),
      completed: z.number().int(),
      lead_time: stats,
      cycle_time: stats,
    }),
  ),
  by_column: z.array(
    z.object({
      column_id: z.guid(),
      key: z.string(),
      name: z.string(),
      samples: z.number().int(),
      avg_seconds: z.number().nullable(),
    }),
  ),
});

type Period = { boardId: string; from: Date; to: Date };

/** Scoped cards of the board and their accepted moves; parameters $1 board, $2 from, $3 to. */
function flowCte(access: Access) {
  const scope = scopeFilter(access, 'tasks.task.view', {
    columns: SCOPE_COLUMNS,
    firstParameter: 4,
  });
  const text = `WITH cards AS (
    SELECT t.id, t.team_id, t.column_id, t.created_at FROM task.task t
    WHERE t.board_id = $1 AND t.ended_at IS NULL AND ${scope.text}
  ), moves AS (
    SELECT tr.task_id, tr.from_column, tr.to_column, tr.at,
      row_number() OVER (PARTITION BY tr.task_id ORDER BY tr.at, tr.id) AS n
    FROM task.transition tr JOIN cards c ON c.id = tr.task_id
    WHERE tr.result = 'accepted'
  )`;
  return { text, values: scope.values };
}

const DURATIONS = `SELECT c.team_id, extract(epoch FROM f.done_at - c.created_at)::float8 AS lead,
    extract(epoch FROM f.done_at - coalesce(f.started_at, c.created_at))::float8 AS cycle
  FROM cards c
  JOIN task.board_column bc ON bc.id = c.column_id AND bc.is_terminal
  CROSS JOIN LATERAL (SELECT
    (SELECT max(m.at) FROM moves m WHERE m.task_id = c.id AND m.to_column = c.column_id) AS done_at,
    (SELECT min(m.at) FROM moves m WHERE m.task_id = c.id AND m.from_column =
      (SELECT id FROM task.board_column WHERE board_id = $1 ORDER BY position LIMIT 1)) AS started_at
  ) f
  WHERE f.done_at >= $2 AND f.done_at < $3`;

const STAT = (column: string) => `avg(${column}) AS ${column}_avg,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ${column}) AS ${column}_p50,
  percentile_cont(0.85) WITHIN GROUP (ORDER BY ${column}) AS ${column}_p85`;

interface DurationRow {
  whole: boolean;
  team_id: string | null;
  team_name: string | null;
  completed: number;
  [stat: string]: unknown;
}

const toStats = (row: DurationRow, column: 'lead' | 'cycle') => ({
  avg_seconds: Number(row[`${column}_avg`]),
  p50_seconds: Number(row[`${column}_p50`]),
  p85_seconds: Number(row[`${column}_p85`]),
});

async function durations(pool: Pool, access: Access, period: Period) {
  const cte = flowCte(access);
  const { rows } = await pool.query<DurationRow>(
    `${cte.text}, done AS (${DURATIONS})
     SELECT grouping(d.team_id) = 1 AS whole, d.team_id, min(tm.name) AS team_name,
       count(*)::int AS completed, ${STAT('lead')}, ${STAT('cycle')}
     FROM done d LEFT JOIN orgs.team tm ON tm.id = d.team_id
     GROUP BY GROUPING SETS ((), (d.team_id))
     ORDER BY whole DESC, team_name NULLS LAST`,
    [period.boardId, period.from, period.to, ...cte.values],
  );
  return rows;
}

async function columnTimes(pool: Pool, access: Access, period: Period) {
  const cte = flowCte(access);
  const { rows } = await pool.query<{
    column_id: string;
    key: string;
    name: string;
    samples: number;
    avg_seconds: number | null;
  }>(
    `${cte.text}, entries AS (
       SELECT c.id AS task_id, 0::bigint AS n, c.created_at AS entered_at,
         coalesce((SELECT m.from_column FROM moves m WHERE m.task_id = c.id AND m.n = 1), c.column_id)
           AS column_id
       FROM cards c
       UNION ALL SELECT task_id, n, at, to_column FROM moves
     ), stays AS (
       SELECT column_id, entered_at,
         lead(entered_at) OVER (PARTITION BY task_id ORDER BY n) AS left_at
       FROM entries
     )
     SELECT bc.id AS column_id, bc.key, bc.name, count(s.left_at)::int AS samples,
       avg(extract(epoch FROM s.left_at - s.entered_at))::float8 AS avg_seconds
     FROM task.board_column bc
     LEFT JOIN stays s ON s.column_id = bc.id AND s.left_at >= $2 AND s.left_at < $3
     WHERE bc.board_id = $1 AND NOT bc.is_terminal
     GROUP BY bc.id ORDER BY bc.position`,
    [period.boardId, period.from, period.to, ...cte.values],
  );
  return rows;
}

async function buildReport(pool: Pool, access: Access, period: Period) {
  const [rows, by_column] = await Promise.all([
    durations(pool, access, period),
    columnTimes(pool, access, period),
  ]);
  // The empty grouping set yields one row (count 0, null stats) even when no card finished.
  const whole = rows.find((row) => row.whole && row.completed > 0);
  return {
    board_id: period.boardId,
    from: period.from.toISOString(),
    to: period.to.toISOString(),
    completed: whole?.completed ?? 0,
    lead_time: whole ? toStats(whole, 'lead') : null,
    cycle_time: whole ? toStats(whole, 'cycle') : null,
    by_team: rows
      .filter((row) => !row.whole)
      .map((row) => ({
        team_id: row.team_id,
        team_name: row.team_name,
        completed: row.completed,
        lead_time: toStats(row, 'lead'),
        cycle_time: toStats(row, 'cycle'),
      })),
    by_column,
  };
}

export function flowReportRoute(
  app: Parameters<FastifyPluginAsyncZod>[0],
  options: { pool: Pool; audit: AuditStore },
) {
  const config = { permission: 'tasks.task.view' as const };
  const routeSchema = { tags: ['tasks'], querystring: flowQuery, response: { 200: flowReport } };
  app.get('/reports/tasks/flow', { config, schema: routeSchema }, async (request, reply) => {
    const access = request.access;
    if (!access) throw new Error('permission guard did not run');
    const to = request.query.to ? new Date(request.query.to) : new Date();
    const from = request.query.from
      ? new Date(request.query.from)
      : new Date(to.getTime() - DEFAULT_PERIOD_DAYS * 86_400_000);
    const board = await options.pool.query(
      'SELECT 1 FROM task.board WHERE id = $1 AND tenant_id = $2',
      [request.query.board_id, access.tenantId],
    );
    if (from >= to)
      return sendProblem(request, reply, {
        status: 400,
        code: 'VALIDATION_FAILED',
        detail: 'from must be before to',
      });
    if (!board.rowCount)
      return sendDenied(options.audit, request, reply, { status: 404, action: 'tasks.task.view' });
    return buildReport(options.pool, access, { boardId: request.query.board_id, from, to });
  });
}
