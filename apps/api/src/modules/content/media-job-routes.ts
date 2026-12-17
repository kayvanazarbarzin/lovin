// Media job routes (T-516, CNT-011/012; behind `feature.content.media`): `POST /assets/{id}/media-jobs`
// queues a probe, clips (time ranges, optional 9:16 crop), frames or a WebM transcode of the asset's
// current version (`content.asset.upload` in its unit; 413 MEDIA_TOO_LARGE / MEDIA_TOO_LONG and 422
// for other refusals, nothing queued); `GET /assets/{id}/media-jobs` lists its jobs with status,
// result (the new assets with their duration and size) or error (`content.asset.view`).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { ASSET_UPLOAD, ASSET_VIEW, findAsset } from './assets.ts';
import {
  createMediaJob,
  listMediaJobs,
  MEDIA_FEATURE,
  mediaJobCreate,
  type MediaJobRow,
} from './media-jobs.ts';

const tags = ['content'];
const params = z.object({ id: z.guid() });
export const jobView = z.object({
  id: z.guid(),
  asset_id: z.guid(),
  asset_version: z.int(),
  kind: z.enum(['probe', 'clips', 'frames', 'transcode', 'cover', 'transcript', 'burn_in']),
  params: z.record(z.string(), z.unknown()),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  attempts: z.int(),
  error: z.string().nullable(),
  result: z.record(z.string(), z.unknown()).nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
// Jobs listed or queued here are on an asset, so they always name one (the table's CHECK).
export const toJobView = (row: MediaJobRow) => ({
  ...row,
  asset_id: String(row.asset_id),
  asset_version: Number(row.asset_version),
  kind: row.kind as z.infer<typeof jobView>['kind'],
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

export const MEDIA_REFUSALS = {
  MEDIA_TOO_LARGE: 413,
  MEDIA_TOO_LONG: 413,
  MEDIA_RANGE_OUTSIDE: 422,
  MEDIA_NOT_VIDEO: 422,
  MEDIA_NOT_FOUND: 404,
} as const;

type App = Parameters<FastifyPluginAsyncZod>[0];

function createRoute(app: App, options: ContentDeps) {
  const create = { tags, params, body: mediaJobCreate, response: { 202: jobView } };
  const write = { permission: ASSET_UPLOAD, feature: MEDIA_FEATURE } as const;
  app.post('/assets/:id/media-jobs', { config: write, schema: create }, async (request, reply) => {
    const actor = assetActor(request);
    const outcome = await transaction(options.pool, async (tx) => {
      const asset =
        actor &&
        (await findAsset(tx, actor.access, {
          id: request.params.id,
          permission: ASSET_UPLOAD,
        }));
      return asset && actor ? createMediaJob(tx, actor, { asset, job: request.body }) : null;
    });
    if (!outcome)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    if (typeof outcome === 'string')
      return sendProblem(request, reply, { status: MEDIA_REFUSALS[outcome], code: outcome });
    return reply.code(202).send(toJobView(outcome));
  });
}

function listRoute(app: App, options: ContentDeps) {
  const list = { tags, params, response: { 200: z.object({ items: z.array(jobView) }) } };
  const read = { permission: ASSET_VIEW, feature: MEDIA_FEATURE } as const;
  app.get('/assets/:id/media-jobs', { config: read, schema: list }, async (request, reply) => {
    const actor = assetActor(request);
    const asset =
      actor &&
      (await findAsset(options.pool, actor.access, {
        id: request.params.id,
        permission: ASSET_VIEW,
      }));
    if (!asset)
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
    return { items: (await listMediaJobs(options.pool, asset.id)).map(toJobView) };
  });
}

export function mediaJobRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    createRoute(app, options);
    listRoute(app, options);
  };
}
