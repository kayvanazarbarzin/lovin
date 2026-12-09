// /campaigns/{id}/touchpoints (T-320): listing needs the campaign in view scope, adding or changing
// needs it in edit scope (else 404 + audit) and still before approval (else 409 CAMPAIGN_LOCKED,
// T-325). PATCH needs `If-Match` (stale = 412).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { EDITABLE, findCampaign } from './campaigns.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';
import {
  ifMatch,
  toTouchpointView,
  touchpointCreate,
  touchpointPatch,
  touchpointView,
  versionOf,
} from './schemas.ts';
import { createTouchpoint, listTouchpoints, updateTouchpoint } from './touchpoints.ts';

const tags = ['marketing'];
const idParams = z.object({ id: z.guid() });
const itemParams = z.object({ id: z.guid(), touchpointId: z.guid() });
const path = '/campaigns/:id/touchpoints';
const LOCKED = { status: 409, code: 'CAMPAIGN_LOCKED' } as const;

function listRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const response = { 200: z.object({ items: z.array(touchpointView) }) };
    const schema = { tags, params: idParams, response };
    app.get(path, { config: { permission: VIEW }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      const campaign =
        actor &&
        (await findCampaign(options.pool, actor.access, {
          id: request.params.id,
          permission: VIEW,
        }));
      if (!campaign)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const rows = await listTouchpoints(options.pool, campaign.id);
      return reply.send({ items: rows.map(toTouchpointView) });
    });
  };
}

function createRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags,
      params: idParams,
      body: touchpointCreate,
      response: { 201: touchpointView },
    };
    app.post(path, { config: { permission: EDIT }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const result = await transaction(options.pool, async (tx) => {
        const campaign = await findCampaign(tx, actor.access, {
          id: request.params.id,
          permission: EDIT,
          lock: true,
        });
        if (!campaign) return { kind: 'missing' } as const;
        if (!EDITABLE.has(campaign.status)) return { kind: 'locked' } as const;
        return createTouchpoint(tx, actor, { campaign, fields: request.body });
      });
      if (result.kind === 'missing')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      if (result.kind === 'locked') return sendProblem(request, reply, LOCKED);
      const view = toTouchpointView(result.row);
      return reply.code(201).header('etag', `"${view.version}"`).send(view);
    });
  };
}

function patchRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags,
      params: itemParams,
      headers: ifMatch,
      body: touchpointPatch,
      response: { 200: touchpointView },
    };
    const route = `${path}/:touchpointId`;
    app.patch(route, { config: { permission: EDIT }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const { id, touchpointId } = request.params;
      const version = versionOf(request.headers['if-match']);
      const result = await transaction(options.pool, async (tx) => {
        const campaign = await findCampaign(tx, actor.access, { id, permission: EDIT, lock: true });
        if (!campaign) return { kind: 'missing' } as const;
        if (!EDITABLE.has(campaign.status)) return { kind: 'locked' } as const;
        const input = { campaignId: id, id: touchpointId, version, fields: request.body };
        return updateTouchpoint(tx, actor, input);
      });
      if (result.kind === 'missing' || result.kind === 'denied')
        return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      if (result.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (result.kind === 'invalid')
        return sendProblem(request, reply, { status: 422, code: result.code });
      if (result.kind === 'locked') return sendProblem(request, reply, LOCKED);
      const view = toTouchpointView(result.row);
      return reply.header('etag', `"${view.version}"`).send(view);
    });
  };
}

export function touchpointRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(listRoute(options));
    await app.register(createRoute(options));
    await app.register(patchRoute(options));
  };
}
