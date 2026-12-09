// /drafts (T-315): list, read, versions, diff and create. A hidden draft = 404 + audit; a brand
// outside the create scope = 404 + audit; an unknown brief or asset = 422; an image asset with an
// expired licence = 409 ASSET_LICENCE_EXPIRED. Saving and rollback: draft-version-routes.ts;
// comments: draft-comments.ts.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { findBrand } from './brands.ts';
import { CREATE } from './content-record.ts';
import { commentRoutes } from './draft-comments.ts';
import { diffBlocks } from './draft-diff.ts';
import { sendDetail, visibleDraft } from './draft-http.ts';
import {
  diffQuery,
  diffView,
  draftCreate,
  draftDetail,
  draftParams,
  draftQuery,
  draftView,
  toDiffView,
  toDraftView,
  toVersionMeta,
  toVersionView,
  versionMetaView,
  versionParams,
  versionView,
} from './draft-schema.ts';
import { startDraft } from './draft-service.ts';
import { versionRoutes } from './draft-version-routes.ts';
import { reviewRoutes } from './review-routes.ts';
import { DRAFT_VIEW, findVersion, listDrafts, listVersions } from './drafts.ts';

const tags = ['content'];
const config = { permission: DRAFT_VIEW } as const;
const notFound = { status: 404, action: DRAFT_VIEW } as const;

function readRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const list = {
      tags,
      querystring: draftQuery,
      response: { 200: z.object({ items: z.array(draftView) }) },
    };
    app.get('/drafts', { config, schema: list }, async (request, reply) => {
      const actor = assetActor(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: DRAFT_VIEW });
      const filter = { brandId: request.query.brand_id, format: request.query.format };
      const rows = await listDrafts(options.pool, actor.access, filter);
      return reply.send({ items: rows.map(toDraftView) });
    });
    const read = { tags, params: draftParams, response: { 200: draftDetail } };
    app.get('/drafts/:id', { config, schema: read }, async (request, reply) => {
      const draft = await visibleDraft(options.pool, request, request.params.id);
      if (!draft) return sendDenied(options.audit, request, reply, notFound);
      const current = await findVersion(options.pool, draft.id, draft.current_version);
      return sendDetail(reply, options.pool, { draft, blocks: current?.body.blocks ?? [] });
    });
  };
}

function versionReadRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const response = { 200: z.object({ items: z.array(versionMetaView) }) };
    const list = { tags, params: draftParams, response };
    app.get('/drafts/:id/versions', { config, schema: list }, async (request, reply) => {
      const draft = await visibleDraft(options.pool, request, request.params.id);
      if (!draft) return sendDenied(options.audit, request, reply, notFound);
      const rows = await listVersions(options.pool, draft.id);
      return reply.send({ items: rows.map(toVersionMeta) });
    });
    const one = { tags, params: versionParams, response: { 200: versionView } };
    app.get('/drafts/:id/versions/:number', { config, schema: one }, async (request, reply) => {
      const draft = await visibleDraft(options.pool, request, request.params.id);
      if (!draft) return sendDenied(options.audit, request, reply, notFound);
      const row = await findVersion(options.pool, draft.id, request.params.number);
      if (!row) return sendProblem(request, reply, { status: 404, code: 'VERSION_NOT_FOUND' });
      return reply.send(toVersionView(row));
    });
    const diff = { tags, params: draftParams, querystring: diffQuery, response: { 200: diffView } };
    app.get('/drafts/:id/diff', { config, schema: diff }, async (request, reply) => {
      const draft = await visibleDraft(options.pool, request, request.params.id);
      if (!draft) return sendDenied(options.audit, request, reply, notFound);
      const { from, to } = request.query;
      const [before, after] = await Promise.all([
        findVersion(options.pool, draft.id, from),
        findVersion(options.pool, draft.id, to),
      ]);
      if (!before || !after)
        return sendProblem(request, reply, { status: 404, code: 'VERSION_NOT_FOUND' });
      return reply.send(toDiffView(from, to, diffBlocks(before.body.blocks, after.body.blocks)));
    });
  };
}

function createRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const create = { tags, body: draftCreate, response: { 201: draftDetail } };
    app.post(
      '/drafts',
      { config: { permission: CREATE }, schema: create },
      async (request, reply) => {
        const actor = assetActor(request);
        const { brand_id: id, brief_id: briefId, format, title, blocks } = request.body;
        const brand =
          actor && (await findBrand(options.pool, actor.access, { id, permission: CREATE }));
        if (!actor || !brand)
          return sendDenied(options.audit, request, reply, { status: 404, action: CREATE });
        const input = { brand, briefId, format, title, body: { blocks } };
        const result = await transaction(options.pool, (tx) => startDraft(tx, actor, input));
        if (result.kind === 'refused') return sendProblem(request, reply, result);
        const detail = { draft: result.draft, blocks: result.saved.body.blocks, status: 201 };
        return sendDetail(reply, options.pool, detail);
      },
    );
  };
}

export function draftRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(versionReadRoutes(options));
    await app.register(createRoute(options));
    await app.register(versionRoutes(options));
    await app.register(commentRoutes(options));
    await app.register(reviewRoutes(options));
  };
}
