// /ideas (T-313). A brand outside the create scope or a hidden idea = 404 + audit; PATCH needs
// `If-Match` (stale = 412, converted idea = 409 IDEA_CONVERTED); a bad brief/asset reference = 422.
// POST /ideas/{id}/task also needs `tasks.task.create` (403) and a `content` board (409).
import { hasPermission } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { findBrand } from './brands.ts';
import { CREATE, EDIT, READ } from './content-record.ts';
import { editIdea, submitIdea, type IdeaResult } from './idea-service.ts';
import { convertIdea } from './idea-task.ts';
import { findIdea, listIdeas } from './ideas.ts';
import { ideaCreate, ideaPatch, ideaQuery, ideaView, toIdeaView } from './studio-schema.ts';

const tags = ['content'];
const idParams = z.object({ id: z.guid() });
const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });
const TASK_CREATE = 'tasks.task.create';

type Exchange = { request: FastifyRequest; reply: FastifyReply };

function sendResult(
  deps: ContentDeps,
  { request, reply }: Exchange,
  result: IdeaResult,
  status = 200,
) {
  if (result.kind === 'saved')
    return reply
      .code(status)
      .header('etag', `"${result.row.version}"`)
      .send(toIdeaView(result.row, result.duplicates));
  if (result.kind === 'missing')
    return sendDenied(deps.audit, request, reply, { status: 404, action: EDIT });
  if (result.kind === 'stale')
    return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
  if (result.kind === 'converted')
    return sendProblem(request, reply, { status: 409, code: 'IDEA_CONVERTED' });
  return sendProblem(request, reply, { status: 422, code: result.code });
}

function readRoutes(deps: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: READ } as const;
    const response = { 200: z.object({ items: z.array(ideaView) }) };
    app.get(
      '/ideas',
      { config, schema: { tags, querystring: ideaQuery, response } },
      async (request, reply) => {
        const actor = assetActor(request);
        if (!actor) return sendDenied(deps.audit, request, reply, { status: 403, action: READ });
        const { brand_id: brandId, status, tag } = request.query;
        const rows = await listIdeas(deps.pool, actor.access, { brandId, status, tag });
        return reply.send({ items: rows.map((row) => toIdeaView(row)) });
      },
    );
    const read = { tags, params: idParams, response: { 200: ideaView } };
    app.get('/ideas/:id', { config, schema: read }, async (request, reply) => {
      const actor = assetActor(request);
      const id = request.params.id;
      const row = actor && (await findIdea(deps.pool, actor.access, { id, permission: READ }));
      if (!row) return sendDenied(deps.audit, request, reply, { status: 404, action: READ });
      return reply.header('etag', `"${row.version}"`).send(toIdeaView(row));
    });
  };
}

function writeRoutes(deps: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const create = { tags, body: ideaCreate, response: { 201: ideaView } };
    app.post(
      '/ideas',
      { config: { permission: CREATE }, schema: create },
      async (request, reply) => {
        const actor = assetActor(request);
        const { brand_id: id, ...fields } = request.body;
        const brand =
          actor && (await findBrand(deps.pool, actor.access, { id, permission: CREATE }));
        if (!actor || !brand)
          return sendDenied(deps.audit, request, reply, { status: 404, action: CREATE });
        const input = { brand, fields, embed: deps.embed };
        const result = await transaction(deps.pool, (tx) => submitIdea(tx, actor, input));
        return sendResult(deps, { request, reply }, result, 201);
      },
    );
    const patch = {
      tags,
      params: idParams,
      headers: ifMatch,
      body: ideaPatch,
      response: { 200: ideaView },
    };
    app.patch(
      '/ideas/:id',
      { config: { permission: EDIT }, schema: patch },
      async (request, reply) => {
        const actor = assetActor(request);
        if (!actor) return sendDenied(deps.audit, request, reply, { status: 404, action: EDIT });
        const version = Number(request.headers['if-match'].replace(/\D/g, ''));
        const input = { id: request.params.id, version, fields: request.body, embed: deps.embed };
        const result = await transaction(deps.pool, (tx) => editIdea(tx, actor, input));
        return sendResult(deps, { request, reply }, result);
      },
    );
  };
}

function taskRoute(deps: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params: idParams, response: { 201: ideaView } };
    app.post(
      '/ideas/:id/task',
      { config: { permission: EDIT }, schema },
      async (request, reply) => {
        const actor = assetActor(request);
        if (!actor || !hasPermission(actor.access, TASK_CREATE))
          return sendDenied(deps.audit, request, reply, { status: 403, action: TASK_CREATE });
        const result = await transaction(deps.pool, (tx) =>
          convertIdea(tx, actor, request.params.id),
        );
        if (result.kind === 'missing')
          return sendDenied(deps.audit, request, reply, { status: 404, action: EDIT });
        if (result.kind === 'not_new')
          return sendProblem(request, reply, { status: 409, code: 'IDEA_NOT_NEW' });
        if (result.kind === 'no_board')
          return sendProblem(request, reply, { status: 409, code: 'NO_CONTENT_BOARD' });
        return reply
          .code(201)
          .header('etag', `"${result.row.version}"`)
          .send(toIdeaView(result.row));
      },
    );
  };
}

export function ideaRoutes(deps: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(deps));
    await app.register(writeRoutes(deps));
    await app.register(taskRoute(deps));
  };
}
