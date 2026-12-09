// Renders over HTTP (T-317). `POST /drafts/{id}/renders` (content.draft.edit) only queues the job:
// 202 + the render (its id is the job id); the worker draws it (PRD §7.2). A template of another
// brand is 422 UNKNOWN_TEMPLATE; text the channel format cannot take is 422 (NOTHING_TO_RENDER,
// TEXT_TOO_LONG, TOO_MANY_SLIDES). `GET /drafts/{id}/renders` (content.draft.view) shows each
// render's status and files; `GET /renders/{id}/files/{number}/url` signs one file for download.
import { MAX_URL_SECONDS } from '@lavin/files';
import { readChannelFormats } from '@lavin/settings';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit } from '../audit/index.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { EDIT } from './content-record.ts';
import { visibleDraft } from './draft-http.ts';
import { draftParams } from './draft-schema.ts';
import { DRAFT_VIEW, findDraft, findVersion } from './drafts.ts';
import { canvasOf, pagesOf, textProblem, type TextProblem } from './render-pages.ts';
import { findRender, listRenders, queueRender, type RenderRow } from './renders.ts';
import { TEMPLATE_KINDS } from './template-schema.ts';
import { findTemplate, TEMPLATE_VIEW } from './templates.ts';

const tags = ['content'];
const fileView = z.object({
  number: z.number().int(),
  media_type: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  size: z.number().int(),
});
const renderView = z.object({
  id: z.guid(),
  draft_id: z.guid(),
  version_number: z.number().int(),
  template_id: z.guid(),
  template_version: z.number().int(),
  kind: z.enum(TEMPLATE_KINDS),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  error: z.enum(['TEXT_OUTSIDE_SAFE_AREA', 'RENDER_FAILED']).nullable(),
  files: z.array(fileView),
  requested_by: z.guid(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

const toRenderView = (row: RenderRow) => ({
  ...{ id: row.id, draft_id: row.draft_id, version_number: row.version_number },
  ...{ template_id: row.template_id, template_version: row.template_version, kind: row.kind },
  ...{ status: row.status, error: row.error, requested_by: row.requested_by },
  files: row.files.map(({ object_key: _key, ...file }) => file),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

type App = Parameters<FastifyPluginAsyncZod>[0];
type Queued = 'missing' | 'template' | TextProblem | RenderRow;
const urlParams = z.object({ id: z.guid(), number: z.coerce.number().int().min(1) });
type UrlParams = z.infer<typeof urlParams>;
type Request = FastifyRequest<{ Params: { id: string }; Body: { template_id: string } }>;

async function queue(options: ContentDeps, request: Request): Promise<Queued> {
  const actor = assetActor(request);
  if (!actor) return 'missing';
  return transaction(options.pool, async (tx) => {
    const draft = await findDraft(tx, actor.access, { id: request.params.id, permission: EDIT });
    if (!draft) return 'missing';
    const lookup = { id: request.body.template_id, permission: TEMPLATE_VIEW };
    const template = await findTemplate(tx, actor.access, lookup);
    if (!template || template.brand_id !== draft.brand_id) return 'template';
    const body = (await findVersion(tx, draft.id, draft.current_version))?.body;
    const formats = await readChannelFormats(tx, actor.access.tenantId);
    const problem = textProblem(template.kind, pagesOf(template.kind, body?.blocks ?? []), formats);
    if (problem) return problem;
    return queueRender(tx, actor, { draft, template, canvas: canvasOf(template.kind, formats) });
  });
}

function queueRoute(app: App, options: ContentDeps) {
  const body = z.strictObject({ template_id: z.guid() });
  const schema = { tags, params: draftParams, body, response: { 202: renderView } };
  app.post(
    '/drafts/:id/renders',
    { config: { permission: EDIT }, schema },
    async (request, reply) => {
      const result = await queue(options, request);
      if (result === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result === 'template')
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_TEMPLATE' });
      if (typeof result === 'string')
        return sendProblem(request, reply, { status: 422, code: result });
      return reply.code(202).send(toRenderView(result));
    },
  );
}

function listRoute(app: App, options: ContentDeps) {
  const response = { 200: z.object({ items: z.array(renderView) }) };
  const config = { permission: DRAFT_VIEW } as const;
  app.get(
    '/drafts/:id/renders',
    { config, schema: { tags, params: draftParams, response } },
    async (request, reply) => {
      const draft = await visibleDraft(options.pool, request, request.params.id);
      if (!draft)
        return sendDenied(options.audit, request, reply, { status: 404, action: DRAFT_VIEW });
      return { items: (await listRenders(options.pool, draft.id)).map(toRenderView) };
    },
  );
}

/** One stored file of a render the caller can see (via its draft), else undefined. */
async function visibleFile(options: ContentDeps, request: FastifyRequest, input: UrlParams) {
  const render = await findRender(options.pool, input.id);
  const draft = render && (await visibleDraft(options.pool, request, render.draft_id));
  const file = draft && render.files.find((item) => item.number === input.number);
  return render && file ? { render, file } : undefined;
}

function urlRoute(app: App, options: ContentDeps) {
  const response = { 200: z.object({ url: z.url(), expires_at: z.string() }) };
  const schema = { tags, params: urlParams, response };
  const config = { permission: DRAFT_VIEW } as const;
  app.get('/renders/:id/files/:number/url', { config, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const found = actor && (await visibleFile(options, request, request.params));
    if (!actor || !found)
      return sendDenied(options.audit, request, reply, { status: 404, action: DRAFT_VIEW });
    if (!options.files)
      return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
    const { render, file } = found;
    const fileName = `${render.kind}-${file.number}.${file.object_key.split('.').at(-1)}`;
    const seconds = MAX_URL_SECONDS;
    const url = await options.files.store.downloadUrl(file.object_key, { fileName, seconds });
    await transaction(options.pool, (tx) =>
      writeAudit(tx, {
        ...{ tenant_id: actor.access.tenantId, actor_type: 'user', actor_id: actor.actorId },
        ...{ action: 'content.render.download', entity_type: 'content.render' },
        ...{ entity_id: render.id, changes: { number: file.number }, outcome: 'success' },
        correlation_id: actor.correlationId,
      }),
    );
    return { url, expires_at: new Date(Date.now() + seconds * 1000).toISOString() };
  });
}

export function renderRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    queueRoute(app, options);
    listRoute(app, options);
    urlRoute(app, options);
  };
}
