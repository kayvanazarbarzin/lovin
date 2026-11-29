// Card dependencies (T-117): "A depends on B" means A cannot enter a terminal column until B is in
// one. A link that would close a cycle is refused (409 DEPENDENCY_CYCLE); both cards must be on the
// caller's boards and inside their edit scope.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { cardOrDeny, type Card, type CardDeps } from './guard.ts';
import { scopedTask } from './repo.ts';
import { taskParams } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
type Database = Pick<PoolClient, 'query'>;
const EDIT = 'tasks.task.edit';

/** True when `dependsOnId` already depends (directly or not) on `taskId`. */
export async function wouldCycle(db: Database, taskId: string, dependsOnId: string) {
  const { rows } = await db.query(
    `WITH RECURSIVE reach(id) AS (
       SELECT depends_on_id FROM task.dependency WHERE task_id = $2
       UNION
       SELECT d.depends_on_id FROM task.dependency d JOIN reach r ON d.task_id = r.id
     )
     SELECT 1 FROM reach WHERE id = $1 LIMIT 1`,
    [taskId, dependsOnId],
  );
  return taskId === dependsOnId || rows.length > 0;
}

/** True when the task depends on a card that is not yet in a terminal column. */
export async function hasOpenDependency(db: Database, taskId: string) {
  const { rows } = await db.query(
    `SELECT 1 FROM task.dependency d
       JOIN task.task p ON p.id = d.depends_on_id
       JOIN task.board_column c ON c.id = p.column_id
      WHERE d.task_id = $1 AND NOT c.is_terminal LIMIT 1`,
    [taskId],
  );
  return rows.length > 0;
}

const linkParams = taskParams.extend({ dependsOnId: z.guid() });
const linkBody = z.strictObject({ depends_on_id: z.guid() });

async function auditLink(
  tx: PoolClient,
  card: { tenantId: string; userId: string },
  input: {
    action: string;
    taskId: string;
    dependsOnId: string;
    correlationId: string;
  },
) {
  await writeAudit(tx, {
    tenant_id: card.tenantId,
    actor_type: 'user',
    actor_id: card.userId,
    action: input.action,
    entity_type: 'task',
    entity_id: input.taskId,
    changes: { depends_on_id: input.dependsOnId },
    outcome: 'success',
    correlation_id: input.correlationId,
  });
}

/** Adds the link unless it closes a cycle (false). */
function addLink(
  deps: CardDeps,
  card: Card,
  input: { dependsOnId: string; correlationId: string },
) {
  return transaction(deps.pool, async (tx) => {
    // One writer at a time per tenant, so two concurrent links cannot close a cycle together.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('task.dependency:' || $1))", [
      card.access.tenantId,
    ]);
    if (await wouldCycle(tx, card.task.id, input.dependsOnId)) return false;
    await tx.query(
      'INSERT INTO task.dependency (task_id, depends_on_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [card.task.id, input.dependsOnId],
    );
    await auditLink(
      tx,
      { tenantId: card.access.tenantId, userId: card.userId },
      { action: 'tasks.task.dependency_add', taskId: card.task.id, ...input },
    );
    return true;
  });
}

function addRoute(app: App, deps: CardDeps) {
  const schema = {
    tags: ['tasks'],
    params: taskParams,
    body: linkBody,
    response: { 204: z.null() },
  };
  app.post(
    '/tasks/:id/dependencies',
    { config: { permission: EDIT }, schema },
    async (request, reply) => {
      const card = await cardOrDeny(
        deps,
        { request, reply },
        { id: request.params.id, permission: EDIT },
      );
      if (!card) return reply;
      const dependsOnId = request.body.depends_on_id;
      const other = await scopedTask(deps.pool, card.access, { id: dependsOnId, permission: EDIT });
      if (!other) return sendDenied(deps.audit, request, reply, { status: 404, action: EDIT });
      const added = await addLink(deps, card, { dependsOnId, correlationId: request.id });
      if (!added) return sendProblem(request, reply, { status: 409, code: 'DEPENDENCY_CYCLE' });
      return reply.code(204).send(null);
    },
  );
}

function removeRoute(app: App, deps: CardDeps) {
  const schema = { tags: ['tasks'], params: linkParams, response: { 204: z.null() } };
  const url = '/tasks/:id/dependencies/:dependsOnId';
  app.delete(url, { config: { permission: EDIT }, schema }, async (request, reply) => {
    const card = await cardOrDeny(
      deps,
      { request, reply },
      { id: request.params.id, permission: EDIT },
    );
    if (!card) return reply;
    const { dependsOnId } = request.params;
    if (!(await scopedTask(deps.pool, card.access, { id: dependsOnId, permission: EDIT })))
      return sendDenied(deps.audit, request, reply, { status: 404, action: EDIT });
    await transaction(deps.pool, async (tx) => {
      const { rowCount } = await tx.query(
        'DELETE FROM task.dependency WHERE task_id = $1 AND depends_on_id = $2',
        [card.task.id, dependsOnId],
      );
      if (!rowCount) return;
      await auditLink(
        tx,
        { tenantId: card.access.tenantId, userId: card.userId },
        {
          action: 'tasks.task.dependency_remove',
          taskId: card.task.id,
          dependsOnId,
          correlationId: request.id,
        },
      );
    });
    return reply.code(204).send(null);
  });
}

export function dependencyRoutes(app: App, deps: CardDeps) {
  addRoute(app, deps);
  removeRoute(app, deps);
}
