// /briefs (T-313). A brand outside the caller's create scope = 404 + audit; a hidden brief = 404 +
// audit; PATCH needs `If-Match` (stale = 412). ETag = version.
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { findBrand } from './brands.ts';
import { createBrief, findBrief, listBriefs, updateBrief, type BriefRow } from './briefs.ts';
import { CREATE, EDIT, READ } from './content-record.ts';
import { briefCreate, briefPatch, briefQuery, briefView, toBriefView } from './studio-schema.ts';

const tags = ['content'];
const idParams = z.object({ id: z.guid() });
const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });

const send = (reply: FastifyReply, row: BriefRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toBriefView(row));

function readRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: READ } as const;
    const response = { 200: z.object({ items: z.array(briefView) }) };
    app.get(
      '/briefs',
      { config, schema: { tags, querystring: briefQuery, response } },
      async (request, reply) => {
        const actor = assetActor(request);
        if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: READ });
        const rows = await listBriefs(options.pool, actor.access, request.query.brand_id);
        return reply.send({ items: rows.map(toBriefView) });
      },
    );
    const read = { tags, params: idParams, response: { 200: briefView } };
    app.get('/briefs/:id', { config, schema: read }, async (request, reply) => {
      const actor = assetActor(request);
      const id = request.params.id;
      const row = actor && (await findBrief(options.pool, actor.access, { id, permission: READ }));
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: READ });
      return send(reply, row);
    });
  };
}

function createRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const create = { tags, body: briefCreate, response: { 201: briefView } };
    app.post(
      '/briefs',
      { config: { permission: CREATE }, schema: create },
      async (request, reply) => {
        const actor = assetActor(request);
        const { brand_id: id, ...fields } = request.body;
        const brand =
          actor && (await findBrand(options.pool, actor.access, { id, permission: CREATE }));
        if (!actor || !brand)
          return sendDenied(options.audit, request, reply, { status: 404, action: CREATE });
        const row = await transaction(options.pool, (tx) =>
          createBrief(tx, actor, { brand, fields }),
        );
        return send(reply, row, 201);
      },
    );
  };
}

function patchRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const patch = {
      tags,
      params: idParams,
      headers: ifMatch,
      body: briefPatch,
      response: { 200: briefView },
    };
    app.patch(
      '/briefs/:id',
      { config: { permission: EDIT }, schema: patch },
      async (request, reply) => {
        const actor = assetActor(request);
        if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
        const version = Number(request.headers['if-match'].replace(/\D/g, ''));
        const input = { id: request.params.id, version, fields: request.body };
        const result = await transaction(options.pool, (tx) => updateBrief(tx, actor, input));
        if (result.kind === 'missing')
          return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
        if (result.kind === 'stale')
          return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
        return send(reply, result.row);
      },
    );
  };
}

export function briefRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
  };
}
