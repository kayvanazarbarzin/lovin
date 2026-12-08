// Draft comments with mentions (T-315). Read with `content.draft.view`, written with
// `content.draft.comment` in the caller's scope (hidden draft = 404 + audit). Mentioned users must
// be active users of the tenant (else 422 UNKNOWN_MENTION); one comment writes one
// notification.requested.v1 for its distinct mentioned users other than the author, in the same
// transaction. The notification names the draft id only: a mentioned user may not see the draft.
import { writeAudit } from '../audit/index.ts';
import { createEvent, writeOutbox } from '@lavin/events';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import type { Actor } from './assets.ts';
import { visibleDraft } from './draft-http.ts';
import { draftParams } from './draft-schema.ts';
import { DRAFT_COMMENT, DRAFT_VIEW, findDraft, type DraftRow } from './drafts.ts';

const tags = ['content'];
const commentView = z.object({
  id: z.guid(),
  version_number: z.number().int(),
  author_id: z.guid(),
  body: z.string(),
  mentions: z.array(z.guid()),
  created_at: z.iso.datetime(),
});
const commentCreate = z.strictObject({
  body: z.string().overwrite(normalizePersian).min(1).max(4000),
  mentions: z.array(z.guid()).max(20).default([]),
  version_number: z.int().min(1).optional(),
});
const COLUMNS = `id, version_number, author_id, body, mentions,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;
type Comment = z.infer<typeof commentView>;
type NewComment = { draft: DraftRow; body: string; mentions: string[]; versionNumber: number };

async function activeUsers(db: ClientBase, tenantId: string, ids: string[]) {
  if (!ids.length) return 0;
  const { rows } = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM orgs.user_profile
      WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND status = 'active'`,
    [tenantId, ids],
  );
  return rows[0]?.count ?? 0;
}

async function notifyMentions(tx: ClientBase, actor: Actor, comment: Comment, draftId: string) {
  const users = comment.mentions.filter((id) => id !== actor.actorId);
  if (!users.length) return;
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'notification.requested.v1',
      schema_version: 1,
      aggregate_type: 'draft_comment',
      aggregate_id: comment.id,
      aggregate_version: 1,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: { to_users: users, template: 'content.mentioned', draft_id: draftId },
    }),
  );
}

async function saveComment(tx: ClientBase, actor: Actor, input: NewComment) {
  const { rows } = await tx.query<Comment>(
    `INSERT INTO cntn.comment (tenant_id, draft_id, version_number, author_id, body, mentions)
     VALUES ($1, $2, $3, $4, $5, $6::uuid[]) RETURNING ${COLUMNS}`,
    [
      actor.access.tenantId,
      input.draft.id,
      input.versionNumber,
      actor.actorId,
      input.body,
      input.mentions,
    ],
  );
  const comment = rows[0];
  if (!comment) throw new Error('comment not created');
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: DRAFT_COMMENT,
    entity_type: 'content.draft',
    entity_id: input.draft.id,
    changes: { comment_id: comment.id, mentions: input.mentions.length },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await notifyMentions(tx, actor, comment, input.draft.id);
  return comment;
}

function listRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const response = { 200: z.object({ items: z.array(commentView) }) };
    const list = { tags, params: draftParams, response };
    const config = { permission: DRAFT_VIEW } as const;
    app.get('/drafts/:id/comments', { config, schema: list }, async (request, reply) => {
      const draft = await visibleDraft(options.pool, request, request.params.id);
      if (!draft)
        return sendDenied(options.audit, request, reply, { status: 404, action: DRAFT_VIEW });
      const { rows } = await options.pool.query<Comment>(
        `SELECT ${COLUMNS} FROM cntn.comment WHERE draft_id = $1 ORDER BY created_at, id LIMIT 500`,
        [draft.id],
      );
      return reply.send({ items: rows });
    });
  };
}

function createRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const create = {
      tags,
      params: draftParams,
      body: commentCreate,
      response: { 201: commentView },
    };
    const config = { permission: DRAFT_COMMENT } as const;
    app.post('/drafts/:id/comments', { config, schema: create }, async (request, reply) => {
      const actor = assetActor(request);
      const id = request.params.id;
      const draft =
        actor && (await findDraft(options.pool, actor.access, { id, permission: DRAFT_COMMENT }));
      if (!actor || !draft)
        return sendDenied(options.audit, request, reply, { status: 404, action: DRAFT_COMMENT });
      const versionNumber = request.body.version_number ?? draft.current_version;
      if (versionNumber > draft.current_version)
        return sendProblem(request, reply, { status: 422, code: 'VERSION_NOT_FOUND' });
      const mentions = [...new Set(request.body.mentions)];
      const input = { draft, body: request.body.body, mentions, versionNumber };
      const comment = await transaction(options.pool, async (tx) =>
        (await activeUsers(tx, actor.access.tenantId, mentions)) === mentions.length
          ? saveComment(tx, actor, input)
          : null,
      );
      if (!comment) return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_MENTION' });
      return reply.code(201).send(comment);
    });
  };
}

export function commentRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(listRoute(options));
    await app.register(createRoute(options));
  };
}
