// Content API (ADR-008 §1, T-311): brands, one per business unit. Out of scope = 404 + audit
// (sendDenied); creating for a unit outside the manage scope = 403 + audit; a second brand for a
// unit = 409; PATCH needs `If-Match: "<version>"` and a stale one is 412. ETag = version.
// GET /brands/units = units in the manage scope still without a brand (T-312b). Brand Core
// versions (T-312) live in core-routes.ts, the asset library (T-314) in
// asset-routes.ts, briefs and ideas (T-313) in brief-routes.ts / idea-routes.ts, drafts (T-315) in
// draft-routes.ts, templates and renders (T-317) in template-routes.ts / render-routes.ts, batch
// drafts from ideas and schedule moves (T-323) in draft-batch-routes.ts / schedule-routes.ts.
import type { Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  createBrand,
  findBrand,
  listBrands,
  listOpenUnits,
  MANAGE,
  renameBrand,
  unitAccess,
  VIEW,
  type BrandRow,
} from './brands.ts';
import { aiCopyRoutes } from './ai-copy-routes.ts';
import { brandguardRoutes } from './brandguard-routes.ts';
import { assetRoutes } from './asset-routes.ts';
import type { ContentDeps } from './asset-http.ts';
import { briefRoutes } from './brief-routes.ts';
import { coreRoutes } from './core-routes.ts';
import { draftRoutes } from './draft-routes.ts';
import { ideaRoutes } from './idea-routes.ts';
import { renderRoutes } from './render-routes.ts';
import { publicationRoutes } from './publication-routes.ts';
import { scheduleRoutes } from './schedule-routes.ts';
import { batchRoutes } from './draft-batch-routes.ts';
import { templateRoutes } from './template-routes.ts';
import { coverRoutes } from './covers.ts';
import { mediaJobRoutes } from './media-job-routes.ts';
import { videoProjectRoutes } from './video-project-routes.ts';
import { transcriptAiRoutes } from './transcript-ai-routes.ts';
import { transcriptJobRoutes } from './transcript-job-routes.ts';
import { transcriptRoutes } from './transcript-routes.ts';
import { voiceSuggestRoute } from './voice-suggest.ts';

/** Object storage + scanner for assets (without it uploads and downloads answer 503), etc. */
export type ContentOptions = ContentDeps;

const name = z.string().trim().min(1).max(200).transform(normalizePersian);
const createBody = z.strictObject({ business_unit_id: z.guid(), name });
const patchBody = z.strictObject({ name });
const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,15}"?$/) });
const idParams = z.object({ id: z.guid() });
const brandView = z.object({
  id: z.guid(),
  business_unit_id: z.guid(),
  name: z.string(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
const tags = ['content'];

const toView = (brand: BrandRow) => ({
  id: brand.id,
  business_unit_id: brand.business_unit_id,
  name: brand.name,
  version: Number(brand.version),
  created_at: brand.created_at.toISOString(),
  updated_at: brand.updated_at.toISOString(),
});

const sendBrand = (reply: FastifyReply, brand: BrandRow, status = 200) =>
  reply.code(status).header('etag', `"${brand.version}"`).send(toView(brand));

function readRoutes(options: ContentOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const list = { tags, response: { 200: z.object({ items: z.array(brandView) }) } };
    app.get('/brands', { config, schema: list }, async (request) => {
      const brands = await listBrands(options.pool, request.access as Access);
      return { items: brands.map(toView) };
    });
    const read = { tags, params: idParams, response: { 200: brandView } };
    app.get('/brands/:id', { config, schema: read }, async (request, reply) => {
      const access = request.access as Access;
      const brand = await findBrand(options.pool, access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!brand) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      return sendBrand(reply, brand);
    });
  };
}

function createRoute(options: ContentOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const unitList = z.object({ items: z.array(z.object({ id: z.guid(), name: z.string() })) });
    const units = { tags, response: { 200: unitList } };
    app.get(
      '/brands/units',
      { config: { permission: MANAGE }, schema: units },
      async (request) => ({
        items: await listOpenUnits(options.pool, request.access as Access),
      }),
    );
    const schema = { tags, body: createBody, response: { 201: brandView } };
    app.post('/brands', { config: { permission: MANAGE }, schema }, async (request, reply) => {
      const access = request.access as Access;
      const actorId = access.userId;
      const unitId = request.body.business_unit_id;
      const unit = await unitAccess(options.pool, access, unitId);
      if (unit === 'denied' || !actorId)
        return sendDenied(options.audit, request, reply, { status: 403, action: MANAGE });
      if (unit === 'unknown')
        return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_BUSINESS_UNIT' });
      const actor = { access, actorId, correlationId: request.id };
      const brand = await transaction(options.pool, (tx) =>
        createBrand(tx, actor, { businessUnitId: unitId, name: request.body.name }),
      );
      if (!brand) return sendProblem(request, reply, { status: 409, code: 'BRAND_EXISTS' });
      return sendBrand(reply, brand, 201);
    });
  };
}

function patchRoute(options: ContentOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: MANAGE } as const;
    const schema = {
      tags,
      params: idParams,
      headers: ifMatch,
      body: patchBody,
      response: { 200: brandView },
    };
    app.patch('/brands/:id', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const actorId = access.userId;
      if (!actorId)
        return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
      const actor = { access, actorId, correlationId: request.id };
      const version = Number(request.headers['if-match'].replace(/\D/g, ''));
      const result = await transaction(options.pool, (tx) =>
        renameBrand(tx, actor, { id: request.params.id, version, name: request.body.name }),
      );
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      return sendBrand(reply, result.brand);
    });
  };
}

export function contentRoutes(options: ContentOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
    await app.register(coreRoutes(options));
    await app.register(assetRoutes(options));
    await app.register(briefRoutes(options));
    await app.register(ideaRoutes(options));
    await app.register(draftRoutes(options));
    await app.register(batchRoutes(options));
    await app.register(scheduleRoutes(options));
    await app.register(templateRoutes(options));
    await app.register(renderRoutes(options));
    await app.register(publicationRoutes(options));
    await app.register(aiCopyRoutes(options));
    await app.register(brandguardRoutes(options));
    await app.register(mediaJobRoutes(options));
    await app.register(videoProjectRoutes(options));
    await app.register(transcriptRoutes(options));
    await app.register(transcriptJobRoutes(options));
    await app.register(transcriptAiRoutes(options));
    await app.register(coverRoutes(options));
    await app.register(voiceSuggestRoute(options));
  };
}
