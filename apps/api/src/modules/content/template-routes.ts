// Template studio over HTTP (PRD CNT-009, T-317). GET /templates and /templates/{id}
// (content.brand.view); POST /templates and PATCH /templates/{id} (content.template.manage, If-Match
// on PATCH, a new layout = a new template version). A brand or template outside the caller's scope
// is 404 + audit; a stale If-Match is 412. ETag = template version.
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { assetActor, type ContentDeps } from './asset-http.ts';
import { findBrand } from './brands.ts';
import { ifMatch } from './draft-schema.ts';
import { templateCreate, templatePatch, templateQuery, templateView } from './template-schema.ts';
import {
  changeTemplate,
  createTemplate,
  findTemplate,
  listTemplates,
  TEMPLATE_MANAGE,
  TEMPLATE_VIEW,
  type TemplateRow,
} from './templates.ts';

const tags = ['content'];
const idParams = z.object({ id: z.guid() });
type App = Parameters<FastifyPluginAsyncZod>[0];

export const toTemplateView = (row: TemplateRow) => ({
  id: row.id,
  brand_id: row.brand_id,
  business_unit_id: row.business_unit_id,
  kind: row.kind,
  name: row.name,
  current_version: row.current_version,
  layout: row.layout,
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

const sendTemplate = (reply: FastifyReply, row: TemplateRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toTemplateView(row));

function readRoutes(app: App, options: ContentDeps) {
  const config = { permission: TEMPLATE_VIEW } as const;
  const list = {
    tags,
    querystring: templateQuery,
    response: { 200: z.object({ items: z.array(templateView) }) },
  };
  app.get('/templates', { config, schema: list }, async (request, reply) => {
    const actor = assetActor(request);
    if (!actor)
      return sendDenied(options.audit, request, reply, { status: 403, action: TEMPLATE_VIEW });
    const filter = { brandId: request.query.brand_id, kind: request.query.kind };
    const rows = await listTemplates(options.pool, actor.access, filter);
    return { items: rows.map(toTemplateView) };
  });
  const read = { tags, params: idParams, response: { 200: templateView } };
  app.get('/templates/:id', { config, schema: read }, async (request, reply) => {
    const actor = assetActor(request);
    const lookup = { id: request.params.id, permission: TEMPLATE_VIEW };
    const template = actor && (await findTemplate(options.pool, actor.access, lookup));
    if (!template)
      return sendDenied(options.audit, request, reply, { status: 404, action: TEMPLATE_VIEW });
    return sendTemplate(reply, template);
  });
}

function createRoute(app: App, options: ContentDeps) {
  const schema = { tags, body: templateCreate, response: { 201: templateView } };
  const config = { permission: TEMPLATE_MANAGE } as const;
  app.post('/templates', { config, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const { brand_id: id, kind, name, layout } = request.body;
    const brand =
      actor && (await findBrand(options.pool, actor.access, { id, permission: TEMPLATE_MANAGE }));
    if (!actor || !brand)
      return sendDenied(options.audit, request, reply, { status: 404, action: TEMPLATE_MANAGE });
    const template = await transaction(options.pool, (tx) =>
      createTemplate(tx, actor, { brand, kind, name, layout }),
    );
    return sendTemplate(reply, template, 201);
  });
}

function patchRoute(app: App, options: ContentDeps) {
  const response = { 200: templateView };
  const schema = { tags, params: idParams, headers: ifMatch, body: templatePatch, response };
  const config = { permission: TEMPLATE_MANAGE } as const;
  app.patch('/templates/:id', { config, schema }, async (request, reply) => {
    const actor = assetActor(request);
    const expected = Number(request.headers['if-match'].replace(/\D/g, ''));
    const result = await transaction(options.pool, async (tx) => {
      if (!actor) return 'missing';
      const lookup = { id: request.params.id, permission: TEMPLATE_MANAGE, lock: true };
      const template = await findTemplate(tx, actor.access, lookup);
      if (!template) return 'missing';
      if (Number(template.version) !== expected) return 'stale';
      return changeTemplate(tx, actor, { template, ...request.body });
    });
    if (result === 'missing')
      return sendDenied(options.audit, request, reply, { status: 404, action: TEMPLATE_MANAGE });
    if (result === 'stale')
      return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
    return sendTemplate(reply, result);
  });
}

export function templateRoutes(options: ContentDeps): FastifyPluginAsyncZod {
  return async (app) => {
    readRoutes(app, options);
    createRoute(app, options);
    patchRoute(app, options);
  };
}
