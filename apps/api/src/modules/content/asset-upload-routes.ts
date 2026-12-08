// POST /assets and POST /assets/{id}/versions (T-314): see asset-upload.ts for the file checks.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, sendAsset, type AssetOptions } from './asset-http.ts';
import { assetView, uploadQuery, versionQuery } from './asset-schema.ts';
import { addAssetFile, createAsset, receiveAsset, storeAsset } from './asset-upload.ts';
import { ASSET_UPLOAD, findAsset, kindOf } from './assets.ts';
import { unitAccess } from './brands.ts';

const tags = ['content'];
const config = { permission: ASSET_UPLOAD } as const;

function createRoute(options: AssetOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, querystring: uploadQuery, response: { 201: assetView } };
    app.post('/assets', { config, schema }, async (request, reply) => {
      const actor = assetActor(request);
      const query = request.query;
      const unit = actor
        ? await unitAccess(options.pool, actor.access, query.business_unit_id, ASSET_UPLOAD)
        : 'denied';
      if (!actor || unit === 'denied')
        return sendDenied(options.audit, request, reply, { status: 403, action: ASSET_UPLOAD });
      if (unit === 'unknown')
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_BUSINESS_UNIT' });
      const files = options.files;
      if (!files)
        return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
      const deps = { pool: options.pool, files, tenantId: actor.access.tenantId };
      const file = await receiveAsset({ request, reply }, { ...deps, fileName: query.file_name });
      if (!file) return reply;
      const asset = {
        businessUnitId: query.business_unit_id,
        title: query.title,
        usageRights: query.usage_rights,
        licenceExpiresAt: query.licence_expires_at ?? null,
        tags: query.tags ?? [],
      };
      const row = await storeAsset(deps, file, (tx, objectKey) =>
        createAsset(tx, actor, { asset, file, objectKey }),
      );
      return sendAsset(reply, row, 201);
    });
  };
}

function versionRoute(options: AssetOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const params = z.object({ id: z.guid() });
    const schema = { tags, params, querystring: versionQuery, response: { 201: assetView } };
    app.post('/assets/:id/versions', { config, schema }, async (request, reply) => {
      const actor = assetActor(request);
      const id = request.params.id;
      const visible =
        actor && (await findAsset(options.pool, actor.access, { id, permission: ASSET_UPLOAD }));
      if (!actor || !visible)
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
      const files = options.files;
      if (!files)
        return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
      const deps = { pool: options.pool, files, tenantId: actor.access.tenantId };
      const file = await receiveAsset(
        { request, reply },
        { ...deps, fileName: request.query.file_name },
      );
      if (!file) return reply;
      if (kindOf(file.fileType) !== visible.kind)
        return sendProblem(request, reply, { status: 422, code: 'ASSET_KIND_MISMATCH' });
      const row = await storeAsset(deps, file, async (tx, objectKey) => {
        const asset = await findAsset(tx, actor.access, {
          id,
          permission: ASSET_UPLOAD,
          lock: true,
        });
        if (!asset) throw new Error('asset vanished during upload');
        return addAssetFile(tx, actor, { asset, file, objectKey });
      });
      return sendAsset(reply, row, 201);
    });
  };
}

export function uploadRoutes(options: AssetOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoute(options));
    await app.register(versionRoute(options));
  };
}
