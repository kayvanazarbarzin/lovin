// Card comments with mentions (T-117): POST /tasks/{id}/comments under tasks.task.edit. Mentioned
// users must be active users of the tenant (else 422); each comment writes one
// notification.requested.v1 for its distinct mentioned users (the author is never notified), in
// the same transaction. The notification text names the task id only, never its content, because
// a mentioned user may not be allowed to see the card.
import { createEvent, writeOutbox } from '@lavin/events';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { auditCardChange } from './card-audit.ts';
import { cardOrDeny, type Card, type CardDeps } from './guard.ts';
import { taskParams } from './schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const EDIT = 'tasks.task.edit';

export const comment = z.object({
  id: z.guid(),
  author_id: z.guid(),
  body: z.string(),
  mentions: z.array(z.guid()),
  created_at: z.string(),
});
export const COMMENT_COLUMNS = `id, author_id, body, mentions,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;

const body = z.strictObject({
  body: z.string().overwrite(normalizePersian).min(1).max(4000),
  mentions: z.array(z.guid()).max(20).default([]),
});

async function activeUsers(deps: CardDeps, tenantId: string, ids: string[]) {
  if (!ids.length) return 0;
  const { rows } = await deps.pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM orgs.user_profile
      WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND status = 'active'`,
    [tenantId, ids],
  );
  return rows[0]?.count ?? 0;
}

/** Stores the comment and, for mentioned users other than the author, one notification request. */
async function saveComment(
  deps: CardDeps,
  card: Card,
  input: { body: string; mentions: string[]; correlationId: string },
) {
  const notify = input.mentions.filter((id) => id !== card.userId);
  return transaction(deps.pool, async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO task.comment (tenant_id, task_id, author_id, body, mentions)
       VALUES ($1, $2, $3, $4, $5::uuid[]) RETURNING ${COMMENT_COLUMNS}`,
      [card.access.tenantId, card.task.id, card.userId, input.body, input.mentions],
    );
    const created = rows[0] as z.infer<typeof comment>;
    await auditCardChange(tx, card, {
      action: 'tasks.comment.create',
      correlationId: input.correlationId,
      relatedId: created.id,
    });
    if (!notify.length) return created;
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: card.access.tenantId,
        event_type: 'notification.requested.v1',
        schema_version: 1,
        aggregate_type: 'task_comment',
        aggregate_id: created.id,
        aggregate_version: 1,
        correlation_id: input.correlationId,
        actor: { type: 'user', id: card.userId },
        payload: { to_users: notify, template: 'task.mentioned', task_id: card.task.id },
      }),
    );
    return created;
  });
}

export function commentRoutes(app: App, deps: CardDeps) {
  const schema = { tags: ['tasks'], params: taskParams, body, response: { 201: comment } };
  app.post(
    '/tasks/:id/comments',
    { config: { permission: EDIT }, schema },
    async (request, reply) => {
      const card = await cardOrDeny(
        deps,
        { request, reply },
        { id: request.params.id, permission: EDIT },
      );
      if (!card) return reply;
      const mentions = [...new Set(request.body.mentions)];
      if ((await activeUsers(deps, card.access.tenantId, mentions)) !== mentions.length)
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_MENTION' });
      const saved = await saveComment(deps, card, {
        body: request.body.body,
        mentions,
        correlationId: request.id,
      });
      return reply.code(201).send(saved);
    },
  );
}
