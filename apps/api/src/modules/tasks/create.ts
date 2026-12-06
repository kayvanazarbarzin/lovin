// POST /tasks (T-308): a standalone card in the first column of board `board_id`, in the
// board's owner team (else the caller's first team), assigned to and owned by the caller. The new
// card must be inside the caller's `tasks.task.create` scope, checked before commit (as subtasks).
// The agent tool `create_task` calls this route with the user's token.
import { createEvent, writeOutbox } from '@lavin/events';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import type { CardDeps } from './guard.ts';
import { scopedTask, toTask } from './repo.ts';
import { task as taskSchema } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const CREATE = 'tasks.task.create';

const body = z.strictObject({
  board_id: z.guid(),
  title: z.string().overwrite(normalizePersian).min(1).max(300),
  description: z.string().max(5000).optional(),
  priority: z.int().min(1).max(5).optional(),
  due_at: z.iso.datetime({ offset: true }).optional(),
  related_type: z.enum(['lead', 'deal', 'case', 'conversation']).optional(),
  related_id: z.string().min(1).max(100).optional(),
});
type Body = z.infer<typeof body>;
interface Caller {
  tenantId: string;
  userId: string;
  teamId: string | null;
}

async function insertCard(tx: PoolClient, caller: Caller, input: Body) {
  const { rows } = await tx.query<{ id: string; board_id: string; column_id: string }>(
    `INSERT INTO task.task (tenant_id, board_id, column_id, kind, title, description, due_at,
                            assignee_id, owner_id, team_id, business_unit_id, related_type,
                            related_id, priority)
     SELECT b.tenant_id, b.id, c.id, 'standalone', $3, $4, $5, $6, $6, tm.id, tm.business_unit_id,
            $8, $9, $10
       FROM task.board b
       JOIN LATERAL (SELECT id FROM task.board_column WHERE board_id = b.id
                      ORDER BY position LIMIT 1) c ON true
       LEFT JOIN orgs.team tm ON tm.id = coalesce(b.owner_team, $7::uuid)
      WHERE b.tenant_id = $1 AND b.id = $2
     RETURNING id, board_id, column_id`,
    [
      caller.tenantId,
      input.board_id,
      input.title,
      input.description ?? null,
      input.due_at ?? null,
      caller.userId,
      caller.teamId,
      input.related_type ?? null,
      input.related_id ?? null,
      input.priority ?? 3,
    ],
  );
  return rows[0] ?? null;
}

async function record(
  tx: PoolClient,
  caller: Caller,
  input: {
    created: { id: string; board_id: string; column_id: string };
    title: string;
    correlationId: string;
  },
) {
  const { created, correlationId } = input;
  await writeAudit(tx, {
    tenant_id: caller.tenantId,
    actor_type: 'user',
    actor_id: caller.userId,
    action: CREATE,
    entity_type: 'task',
    entity_id: created.id,
    changes: { board_id: created.board_id },
    outcome: 'success',
    correlation_id: correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: caller.tenantId,
      event_type: 'task.created.v1',
      schema_version: 1,
      aggregate_type: 'task',
      aggregate_id: created.id,
      aggregate_version: 1,
      correlation_id: correlationId,
      actor: { type: 'user', id: caller.userId },
      payload: { board_id: created.board_id, column_id: created.column_id, title: input.title },
    }),
  );
}

class Refused extends Error {
  readonly status: 403 | 404;
  constructor(status: 403 | 404) {
    super('task create refused');
    this.status = status;
  }
}

export function createTaskRoute(app: App, deps: CardDeps) {
  const schema = { tags: ['tasks'], body, response: { 201: taskSchema } };
  app.post('/tasks', { config: { permission: CREATE }, schema }, async (request, reply) => {
    const access = request.access;
    if (!access?.userId)
      return sendDenied(deps.audit, request, reply, { status: 403, action: CREATE });
    const caller = {
      tenantId: access.tenantId,
      userId: access.userId,
      teamId: access.teamIds[0] ?? null,
    };
    try {
      const created = await transaction(deps.pool, async (tx) => {
        const row = await insertCard(tx, caller, request.body);
        if (!row) throw new Refused(404);
        const visible = await scopedTask(tx, access, { id: row.id, permission: CREATE });
        if (!visible) throw new Refused(403); // rolls the insert back
        await record(tx, caller, {
          created: row,
          title: request.body.title,
          correlationId: request.id,
        });
        return visible;
      });
      return reply.code(201).send(toTask(created));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (error.status === 404)
        return sendProblem(request, reply, { status: 404, code: 'UNKNOWN_BOARD' });
      return sendDenied(deps.audit, request, reply, { status: 403, action: CREATE });
    }
  });
}
