// Asset library API (T-314). Out of scope = 404 + audit; uploading into a unit outside the upload
// scope = 403 + audit; delete needs `content.asset.delete` (403 at the guard). Downloads are
// presigned URLs of at most 5 minutes, issued after authz and audited. ETag = version.
import { FILE_MEDIA_TYPES, MAX_URL_SECONDS } from '@lavin/files';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { deleteAsset, updateAssetMeta } from './asset-change.ts';
import { assetPatch, assetView, listQuery, toAssetView, urlQuery } from './asset-schema.ts';
import { uploadRoutes } from './asset-upload-routes.ts';
import { assetActor, sendAsset, type ContentDeps } from './asset-http.ts';
import {
  ASSET_DELETE,
  ASSET_UPLOAD,
  ASSET_VIEW,
  assetFiles,
  findAsset,
  listAssets,
  type Actor,
  type AssetRow,
} from './assets.ts';

const tags = ['content'];
const idParams = z.object({ id: z.guid() });
const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });

function readRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: ASSET_VIEW } as const;
    const list = {
      tags,
      querystring: listQuery,
      response: { 200: z.object({ items: z.array(assetView) }) },
    };
    app.get('/assets', { config, schema: list }, async (request, reply) => {
      const actor = assetActor(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 403, action: ASSET_VIEW });
      const { tag, kind, q, business_unit_id: businessUnitId } = request.query;
      const filter = { tag, kind, search: q, businessUnitId };
      const rows = await listAssets(options.pool, actor.access, filter);
      return reply.send({ items: rows.map((row) => toAssetView(row, { file: row.file })) });
    });
    const read = { tags, params: idParams, response: { 200: assetView } };
    app.get('/assets/:id', { config, schema: read }, async (request, reply) => {
      const actor = assetActor(request);
      const asset =
        actor &&
        (await findAsset(options.pool, actor.access, {
          id: request.params.id,
          permission: ASSET_VIEW,
        }));
      if (!asset)
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
      const files = await assetFiles(options.pool, asset.id);
      return reply.header('etag', `"${asset.version}"`).send(toAssetView(asset, { files }));
    });
  };
}

/** Signed URL of one file of a visible asset, audited as a download; null = no such version. */
async function signedUrl(
  options: ContentDeps & { files: NonNullable<ContentDeps['files']> },
  actor: Actor,
  input: { asset: AssetRow; number: number },
) {
  const files = await assetFiles(options.pool, input.asset.id);
  const file = files.find((item) => item.number === input.number);
  if (!file) return null;
  const url = await options.files.store.downloadUrl(file.object_key, {
    fileName: file.file_name,
    seconds: MAX_URL_SECONDS,
  });
  await transaction(options.pool, (tx) =>
    writeAudit(tx, {
      tenant_id: actor.access.tenantId,
      actor_type: 'user',
      actor_id: actor.actorId,
      action: 'content.asset.download',
      entity_type: 'content.asset',
      entity_id: input.asset.id,
      changes: { version: input.number },
      outcome: 'success',
      correlation_id: actor.correlationId,
    }),
  );
  return { url, expires_at: new Date(Date.now() + MAX_URL_SECONDS * 1000).toISOString() };
}

function urlRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const response = { 200: z.object({ url: z.url(), expires_at: z.string() }) };
    const schema = { tags, params: idParams, querystring: urlQuery, response };
    const config = { permission: ASSET_VIEW } as const;
    app.get('/assets/:id/url', { config, schema }, async (request, reply) => {
      const actor = assetActor(request);
      const id = request.params.id;
      const asset =
        actor && (await findAsset(options.pool, actor.access, { id, permission: ASSET_VIEW }));
      if (!actor || !asset)
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
      const files = options.files;
      if (!files)
        return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
      const number = request.query.version ?? asset.current_version;
      const link = await signedUrl({ ...options, files }, actor, { asset, number });
      if (!link) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
      return link;
    });
  };
}

function patchRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags,
      params: idParams,
      headers: ifMatch,
      body: assetPatch,
      response: { 200: assetView },
    };
    const config = { permission: ASSET_UPLOAD } as const;
    app.patch('/assets/:id', { config, schema }, async (request, reply) => {
      const actor = assetActor(request);
      if (!actor)
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
      const version = Number(request.headers['if-match'].replace(/\D/g, ''));
      const input = { id: request.params.id, version, meta: request.body };
      const result = await transaction(options.pool, (tx) => updateAssetMeta(tx, actor, input));
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      return sendAsset(reply, result.asset);
    });
  };
}

function deleteRoute(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params: idParams, response: { 204: z.null() } };
    app.delete(
      '/assets/:id',
      { config: { permission: ASSET_DELETE }, schema },
      async (request, reply) => {
        const actor = assetActor(request);
        const result = actor
          ? await transaction(options.pool, (tx) => deleteAsset(tx, actor, request.params.id))
          : null;
        if (!result || result.kind !== 'changed')
          return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_DELETE });
        return reply.code(204).send(null);
      },
    );
  };
}

/** Uploads get their own child context: the raw-body parsers apply to them only. */
export function assetRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(urlRoute(options));
    await app.register(patchRoute(options));
    await app.register(deleteRoute(options));
    await app.register(async (child) => {
      child.removeAllContentTypeParsers();
      child.addContentTypeParser(
        [...FILE_MEDIA_TYPES, 'application/octet-stream'],
        (_request, payload, done) => done(null, payload),
      );
      await child.register(uploadRoutes(options));
    });
  };
}
