// Subtasks (T-117): POST /tasks/{id}/subtasks creates a standalone card on the parent's board, first
// column, with the parent's team and business unit; the assignee defaults to the caller. The caller
// needs edit scope on the parent and create scope on the new card (checked before commit).
import { normalizePersian } from '@lavin/i18n';
import { createEvent, writeOutbox } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { auditCardChange } from './card-audit.ts';
import { cardOrDeny, type Card, type CardDeps } from './guard.ts';
import { scopedTask, toTask } from './repo.ts';
import { task as taskSchema, taskParams } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const CREATE = 'tasks.task.create';

const body = z.strictObject({
  title: z.string().overwrite(normalizePersian).min(1).max(300),
  assignee_id: z.guid().optional(),
  due_at: z.iso.datetime({ offset: true }).optional(),
  priority: z.int().min(1).max(5).optional(),
});
type Body = z.infer<typeof body>;

async function insertSubtask(tx: PoolClient, card: Card, input: Body) {
  const { rows } = await tx.query<{ id: string; column_id: string }>(
    `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, priority, due_at,
                            assignee_id, team_id, business_unit_id, owner_id, parent_id)
     SELECT p.tenant_id, p.board_id,
            (SELECT id FROM task.board_column WHERE board_id = p.board_id ORDER BY position LIMIT 1),
            'standalone', $2, $3, $4,
            $5,
            p.team_id, p.business_unit_id, $6, p.id
       FROM task.task p WHERE p.id = $1
     RETURNING id, column_id`,
    [
      card.task.id,
      input.title,
      input.priority ?? 3,
      input.due_at ?? null,
      input.assignee_id ?? card.userId,
      card.userId,
    ],
  );
  return rows[0] ?? null;
}

async function announce(
  tx: PoolClient,
  card: Card,
  created: { id: string; column_id: string },
  input: {
    title: string;
    correlationId: string;
  },
) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: card.access.tenantId,
      event_type: 'task.created.v1',
      schema_version: 1,
      aggregate_type: 'task',
      aggregate_id: created.id,
      aggregate_version: 1,
      correlation_id: input.correlationId,
      actor: { type: 'user', id: card.userId },
      payload: {
        board_id: card.task.board_id,
        column_id: created.column_id,
        title: input.title,
        parent_id: card.task.id,
      },
    }),
  );
}

class OutsideScope extends Error {}

async function isMember(deps: CardDeps, tenantId: string, userId: string) {
  const { rowCount } = await deps.pool.query(
    "SELECT 1 FROM orgs.user_profile WHERE id = $1 AND tenant_id = $2 AND status = 'active'",
    [userId, tenantId],
  );
  return rowCount === 1;
}

export function subtaskRoutes(app: App, deps: CardDeps) {
  const schema = { tags: ['tasks'], params: taskParams, body, response: { 201: taskSchema } };
  app.post(
    '/tasks/:id/subtasks',
    { config: { permission: CREATE }, schema },
    async (request, reply) => {
      const card = await cardOrDeny(
        deps,
        { request, reply },
        {
          id: request.params.id,
          permission: 'tasks.task.edit',
        },
      );
      if (!card) return reply;
      const assignee = request.body.assignee_id;
      if (assignee && !(await isMember(deps, card.access.tenantId, assignee)))
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_ASSIGNEE' });
      try {
        const created = await transaction(deps.pool, async (tx) => {
          const row = await insertSubtask(tx, card, request.body);
          if (!row) throw new OutsideScope();
          const visible = await scopedTask(tx, card.access, { id: row.id, permission: CREATE });
          if (!visible) throw new OutsideScope(); // rolls the insert back
          await auditCardChange(tx, card, {
            action: 'tasks.subtask.create',
            correlationId: request.id,
            relatedId: row.id,
          });
          await announce(tx, card, row, { title: request.body.title, correlationId: request.id });
          return visible;
        });
        return reply.code(201).send(toTask(created));
      } catch (error) {
        if (!(error instanceof OutsideScope)) throw error;
        return sendDenied(deps.audit, request, reply, { status: 403, action: CREATE });
      }
    },
  );
}
