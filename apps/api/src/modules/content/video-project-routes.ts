// Video project routes (T-555, ADR-013 §1, §2, §4; behind `feature.content.video_edit`):
// `GET /video-projects` lists the newest ones in the caller's scope (T-556, without timelines);
// `POST /video-projects` creates one in a unit where the caller may upload assets (403 otherwise);
// `GET /video-projects/{id}` reads it (ETag = version); `PUT /video-projects/{id}` replaces title,
// preset and timeline with If-Match (412 when stale); `POST /video-projects/{id}/render-jobs` queues
// a `preview` or `compose` (413 over the limits, 409 without render minutes, 422 for an empty
// timeline or a source that may not be used — nothing is queued); `GET …/render-jobs` lists them.
// `POST /video-projects/from-script` makes one from a reviewed script draft (T-557, 409 while its
// current version is an AI version not yet accepted). Another unit's project is "not found".
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { ASSET_UPLOAD, ASSET_VIEW } from './assets.ts';
import { unitAccess } from './brands.ts';
import { DRAFT_VIEW } from './drafts.ts';
import type { MediaJobRow } from './media-jobs.ts';
import {
  createVideoProject,
  findVideoProject,
  listVideoProjects,
  projectBody,
  projectCreate,
  updateVideoProject,
  VIDEO_FEATURE,
  type VideoProjectRow,
} from './video-projects.ts';
import { listRenders, queueRender, RENDER_KINDS } from './video-renders.ts';
import { projectFromScript } from './video-script.ts';
import { PRESETS } from './video-timeline.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const tags = ['content'];
const params = z.object({ id: z.guid() });
const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });
const view = { permission: ASSET_VIEW, feature: VIDEO_FEATURE } as const;
const edit = { permission: ASSET_UPLOAD, feature: VIDEO_FEATURE } as const;

const projectView = z.object({
  id: z.guid(),
  business_unit_id: z.guid(),
  owner_id: z.guid(),
  title: z.string(),
  preset: z.enum(PRESETS),
  timeline: z.record(z.string(), z.unknown()),
  version: z.int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
const projectSummary = projectView.omit({ timeline: true });
const renderView = z.object({
  id: z.guid(),
  video_project_id: z.guid(),
  kind: z.enum(RENDER_KINDS),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  attempts: z.int(),
  error: z.string().nullable(),
  result: z.record(z.string(), z.unknown()).nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

const REFUSALS = {
  VIDEO_EMPTY: 422,
  VIDEO_SOURCE_INVALID: 422,
  VIDEO_TOO_LONG: 413,
  VIDEO_TOO_MANY_TRACKS: 413,
  MEDIA_TOO_LARGE: 413,
  VIDEO_MINUTES_EXHAUSTED: 409,
  DRAFT_NOT_SCRIPT: 422,
  AI_VERSION_NOT_ACCEPTED: 409,
  SCRIPT_TOO_LONG: 413,
} as const;

const toProjectView = ({ tenant_id: _tenant, ...rest }: VideoProjectRow) => ({
  ...rest,
  version: Number(rest.version),
  created_at: rest.created_at.toISOString(),
  updated_at: rest.updated_at.toISOString(),
});

function sendProject(reply: FastifyReply, row: VideoProjectRow, status = 200) {
  return reply.code(status).header('etag', `"${row.version}"`).send(toProjectView(row));
}

const toRenderView = (row: MediaJobRow) => ({
  id: row.id,
  video_project_id: String(row.video_project_id),
  kind: row.kind as (typeof RENDER_KINDS)[number],
  status: row.status,
  attempts: row.attempts,
  error: row.error,
  result: row.result,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

function createRoute(app: App, options: ContentDeps) {
  const schema = { tags, body: projectCreate, response: { 201: projectView } };
  app.post('/video-projects', { config: edit, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const unitId = request.body.business_unit_id;
    const unit = actor
      ? await unitAccess(options.pool, actor.access, unitId, ASSET_UPLOAD)
      : 'denied';
    if (!actor || unit === 'denied')
      return sendDenied(options.audit, request, reply, { status: 403, action: ASSET_UPLOAD });
    if (unit === 'unknown')
      return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_BUSINESS_UNIT' });
    const row = await transaction(options.pool, (tx) =>
      createVideoProject(tx, actor, request.body),
    );
    if (typeof row === 'string')
      return sendProblem(request, reply, { status: REFUSALS[row], code: row });
    return sendProject(reply, row, 201);
  });
}

function scriptRoute(app: App, options: ContentDeps) {
  const image = z.strictObject({ asset_id: z.guid(), version: z.int().min(1) });
  const body = z.strictObject({
    draft_id: z.guid(),
    preset: z.enum(PRESETS),
    image: image.nullable().default(null),
  });
  const schema = { tags, body, response: { 201: projectView } };
  app.post('/video-projects/from-script', { config: edit, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const outcome = actor
      ? await transaction(options.pool, (tx) => projectFromScript(tx, actor, request.body))
      : ('missing' as const);
    if (outcome === 'missing')
      return sendDenied(options.audit, request, reply, { status: 404, action: DRAFT_VIEW });
    if (outcome === 'denied')
      return sendDenied(options.audit, request, reply, { status: 403, action: ASSET_UPLOAD });
    if (typeof outcome === 'string')
      return sendProblem(request, reply, { status: REFUSALS[outcome], code: outcome });
    return sendProject(reply, outcome, 201);
  });
}

function readRoutes(app: App, options: ContentDeps) {
  const listSchema = { tags, response: { 200: z.object({ items: z.array(projectSummary) }) } };
  app.get('/video-projects', { config: view, schema: listSchema }, async (request, reply) => {
    const actor = assetActor(request);
    if (!actor)
      return sendDenied(options.audit, request, reply, { status: 403, action: ASSET_VIEW });
    const rows = await listVideoProjects(options.pool, actor.access);
    const items = rows.map((row) => {
      const { timeline: _timeline, ...summary } = toProjectView(row);
      return summary;
    });
    return { items };
  });
  const schema = { tags, params, response: { 200: projectView } };
  app.get('/video-projects/:id', { config: view, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const input = { id: request.params.id, permission: ASSET_VIEW };
    const row = actor && (await findVideoProject(options.pool, actor.access, input));
    if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
    return sendProject(reply, row);
  });
}

function updateRoute(app: App, options: ContentDeps) {
  const schema = {
    tags,
    params,
    headers: ifMatch,
    body: projectBody,
    response: { 200: projectView },
  };
  app.put('/video-projects/:id', { config: edit, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const version = Number(request.headers['if-match'].replace(/\D/g, ''));
    const input = { id: request.params.id, version, project: request.body };
    const result = actor
      ? await transaction(options.pool, (tx) => updateVideoProject(tx, actor, input))
      : ({ kind: 'missing' } as const);
    if (result.kind === 'missing')
      return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
    if (result.kind === 'stale')
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    if (result.kind === 'refused')
      return sendProblem(request, reply, { status: REFUSALS[result.code], code: result.code });
    return sendProject(reply, result.row);
  });
}

function renderRoutes(app: App, options: ContentDeps) {
  const body = z.strictObject({ kind: z.enum(RENDER_KINDS) });
  const queue = { tags, params, body, response: { 202: renderView } };
  app.post(
    '/video-projects/:id/render-jobs',
    { config: edit, schema: queue },
    async (request, reply) => {
      const actor = assetActor(request);
      const outcome = await transaction(options.pool, async (tx) => {
        const input = { id: request.params.id, permission: ASSET_UPLOAD, lock: true };
        const project = actor && (await findVideoProject(tx, actor.access, input));
        return project && actor
          ? queueRender(tx, actor, { project, kind: request.body.kind })
          : null;
      });
      if (!outcome)
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_UPLOAD });
      if (typeof outcome === 'string')
        return sendProblem(request, reply, { status: REFUSALS[outcome], code: outcome });
      return reply.code(202).send(toRenderView(outcome));
    },
  );
  const list = { tags, params, response: { 200: z.object({ items: z.array(renderView) }) } };
  app.get(
    '/video-projects/:id/render-jobs',
    { config: view, schema: list },
    async (request, reply) => {
      const actor = assetActor(request);
      const input = { id: request.params.id, permission: ASSET_VIEW };
      const project = actor && (await findVideoProject(options.pool, actor.access, input));
      if (!project)
        return sendDenied(options.audit, request, reply, { status: 404, action: ASSET_VIEW });
      return { items: (await listRenders(options.pool, project.id)).map(toRenderView) };
    },
  );
}

export function videoProjectRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    createRoute(app, options);
    scriptRoute(app, options);
    readRoutes(app, options);
    updateRoute(app, options);
    renderRoutes(app, options);
  };
}
