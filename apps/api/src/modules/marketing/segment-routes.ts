// /marketing/segments (T-322, PRD MKT-003). Read and preview need `marketing.campaign.view`, create
// and edit `marketing.segment.manage`. Out of scope = 404 + audit; a segment outside the manage
// scope = 403 + audit; PATCH needs `If-Match` (stale = 412); a rule or channel change adds a
// version. Previews count only contacts the caller may see (`crm.contact.view`).
import type { Access } from '@lavin/authz';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { VIEW } from './records.ts';
import { previewAudience } from './segment-audience.ts';
import {
  previewBody,
  previewQuery,
  previewView,
  segmentCreate,
  segmentDetail,
  segmentPatch,
  segmentView,
  toSegmentView,
  toVersionView,
} from './segment-schemas.ts';
import {
  createSegment,
  findSegment,
  findVersion,
  listSegments,
  listVersions,
  MANAGE,
  updateSegment,
  type SegmentRow,
} from './segments.ts';
import { ifMatch, versionOf } from './schemas.ts';

const tags = ['marketing'];
const idParams = z.object({ id: z.guid() });

const send = (reply: FastifyReply, row: SegmentRow, status = 200) =>
  reply.code(status).header('etag', `"${row.version}"`).send(toSegmentView(row));

function readRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const list = { tags, response: { 200: z.object({ items: z.array(segmentView) }) } };
    app.get('/marketing/segments', { config, schema: list }, async (request) => {
      const rows = await listSegments(options.pool, request.access as Access, VIEW);
      return { items: rows.map(toSegmentView) };
    });
    const read = { tags, params: idParams, response: { 200: segmentDetail } };
    app.get('/marketing/segments/:id', { config, schema: read }, async (request, reply) => {
      const { pool } = options;
      const row = await findSegment(pool, request.access as Access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const versions = (await listVersions(pool, row.id)).map(toVersionView);
      return reply.header('etag', `"${row.version}"`).send({ ...toSegmentView(row), versions });
    });
  };
}

function previewRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: VIEW } as const;
    const draft = { tags, body: previewBody, response: { 200: previewView } };
    app.post('/marketing/segments/preview', { config, schema: draft }, (request) =>
      previewAudience(options.pool, request.access as Access, request.body),
    );
    const saved = {
      tags,
      params: idParams,
      querystring: previewQuery,
      response: { 200: previewView },
    };
    app.get(
      '/marketing/segments/:id/preview',
      { config, schema: saved },
      async (request, reply) => {
        const { pool } = options;
        const segment = await findSegment(pool, request.access as Access, {
          id: request.params.id,
          permission: VIEW,
        });
        const number = request.query.version ?? segment?.current_version;
        const version =
          segment && number
            ? await findVersion(pool, request.access as Access, { segmentId: segment.id, number })
            : undefined;
        if (!version)
          return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
        return previewAudience(pool, request.access as Access, version);
      },
    );
  };
}

function createRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, body: segmentCreate, response: { 201: segmentView } };
    const config = { permission: MANAGE } as const;
    app.post('/marketing/segments', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 403, action: MANAGE });
      const { business_unit_id: businessUnitId, ...fields } = request.body;
      const result = await transaction(options.pool, (tx) =>
        createSegment(tx, actor, { businessUnitId, fields }),
      );
      if (result.kind === 'denied')
        return sendDenied(options.audit, request, reply, { status: 403, action: MANAGE });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      return send(reply, result.row, 201);
    });
  };
}

function patchRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: MANAGE } as const;
    const schema = {
      tags,
      params: idParams,
      headers: ifMatch,
      body: segmentPatch,
      response: { 200: segmentView },
    };
    app.patch('/marketing/segments/:id', { config, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
      const input = {
        id: request.params.id,
        version: versionOf(request.headers['if-match']),
        fields: request.body,
      };
      const result = await transaction(options.pool, (tx) => updateSegment(tx, actor, input));
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
      if (result.kind === 'denied')
        return sendDenied(options.audit, request, reply, { status: 403, action: MANAGE });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      return send(reply, result.row);
    });
  };
}

export function segmentRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(readRoutes(options));
    await app.register(previewRoutes(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
  };
}
