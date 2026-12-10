// Personal saved views of a board (T-116): GET/POST /tasks/boards/{id}/views, DELETE
// /tasks/views/{id}. A view belongs to its owner only; another user's view id answers 404.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { boardParams, swimlane } from './schema.ts';

const viewFilters = z.strictObject({
  query: z.string().trim().max(100).optional(),
  mine: z.boolean().optional(),
});
const viewInput = z.strictObject({
  name: z.string().trim().min(1).max(60),
  swimlane,
  filters: viewFilters,
});
const view = viewInput.extend({ id: z.guid() });
const viewParams = z.object({ id: z.guid() });

const COLUMNS = 'id, name, swimlane, filters';
const ACTION = 'tasks.board.view';
const config = { permission: ACTION } as const;

type App = Parameters<FastifyPluginAsyncZod>[0];
interface ViewOptions {
  pool: Pool;
  audit: AuditStore;
}

async function boardExists(pool: Pool, access: Access, boardId: string) {
  const { rowCount } = await pool.query(
    'SELECT 1 FROM task.board WHERE id = $1 AND tenant_id = $2',
    [boardId, access.tenantId],
  );
  return rowCount === 1;
}

function listRoute(app: App, { pool, audit }: ViewOptions) {
  const schema = { tags: ['tasks'], params: boardParams, response: { 200: z.array(view) } };
  app.get('/tasks/boards/:boardId/views', { config, schema }, async (request, reply) => {
    const access = request.access;
    if (!access?.userId) return [];
    // Another tenant's board answers 404 like the POST, not an empty list (T-417 sweep).
    if (!(await boardExists(pool, access, request.params.boardId)))
      return sendDenied(audit, request, reply, { status: 404, action: ACTION });
    const { rows } = await pool.query(
      `SELECT ${COLUMNS} FROM task.saved_view
        WHERE board_id = $1 AND owner_id = $2 AND tenant_id = $3 ORDER BY name`,
      [request.params.boardId, access.userId, access.tenantId],
    );
    return rows;
  });
}

function createRoute(app: App, { pool, audit }: ViewOptions) {
  const schema = {
    tags: ['tasks'],
    params: boardParams,
    body: viewInput,
    response: { 201: view },
  };
  app.post('/tasks/boards/:boardId/views', { config, schema }, async (request, reply) => {
    const access = request.access;
    if (!access?.userId) return sendDenied(audit, request, reply, { status: 403, action: ACTION });
    if (!(await boardExists(pool, access, request.params.boardId)))
      return sendDenied(audit, request, reply, { status: 404, action: ACTION });
    const { name, swimlane: lane, filters } = request.body;
    const { rows } = await pool.query(
      `INSERT INTO task.saved_view (tenant_id, board_id, owner_id, name, swimlane, filters)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (owner_id, board_id, name) DO NOTHING RETURNING ${COLUMNS}`,
      [access.tenantId, request.params.boardId, access.userId, name, lane, JSON.stringify(filters)],
    );
    if (!rows[0]) return sendProblem(request, reply, { status: 409, code: 'VIEW_NAME_TAKEN' });
    return reply.code(201).send(rows[0]);
  });
}

function deleteRoute(app: App, { pool, audit }: ViewOptions) {
  const schema = { tags: ['tasks'], params: viewParams, response: { 204: z.null() } };
  app.delete('/tasks/views/:id', { config, schema }, async (request, reply) => {
    const access = request.access;
    const { rowCount } = access?.userId
      ? await pool.query(
          'DELETE FROM task.saved_view WHERE id = $1 AND owner_id = $2 AND tenant_id = $3',
          [request.params.id, access.userId, access.tenantId],
        )
      : { rowCount: 0 };
    if (!rowCount) return sendDenied(audit, request, reply, { status: 404, action: ACTION });
    return reply.code(204).send(null);
  });
}

export function viewRoutes(app: App, options: ViewOptions) {
  listRoute(app, options);
  createRoute(app, options);
  deleteRoute(app, options);
}
