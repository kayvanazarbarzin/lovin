// /campaigns/{id}/touchpoints/{touchpointId}/short-links (T-321): listing (with click counts)
// needs the campaign in view scope, creating one needs it in edit scope; else 404 + audit.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { findCampaign } from './campaigns.ts';
import { actorOf, type MarketingOptions } from './options.ts';
import { EDIT, VIEW } from './records.ts';
import {
  createShortLink,
  listShortLinks,
  shortLinkBase,
  type ShortLinkRow,
} from './short-links.ts';
import { findTouchpoint } from './touchpoints.ts';

const tags = ['marketing'];
const params = z.object({ id: z.guid(), touchpointId: z.guid() });
const path = '/campaigns/:id/touchpoints/:touchpointId/short-links';
const linkCreate = z.strictObject({
  target_url: z.url({ protocol: /^https?$/u }).max(2000),
});
const linkView = z.object({
  id: z.guid(),
  campaign_id: z.guid(),
  touchpoint_id: z.guid(),
  code: z.string(),
  url: z.string(),
  target_url: z.string(),
  utm: z.record(z.string(), z.string()),
  clicks: z.number().int(),
  bot_clicks: z.number().int(),
  created_at: z.iso.datetime(),
});

const toView = (row: ShortLinkRow, base: string) => ({
  ...row,
  url: `${base}/l/${row.code}`,
  created_at: row.created_at.toISOString(),
});

function listRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params, response: { 200: z.object({ items: z.array(linkView) }) } };
    app.get(path, { config: { permission: VIEW }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      const { id, touchpointId } = request.params;
      const campaign =
        actor && (await findCampaign(options.pool, actor.access, { id, permission: VIEW }));
      const touchpoint =
        campaign && (await findTouchpoint(options.pool, { campaignId: id, id: touchpointId }));
      if (!actor || !touchpoint)
        return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const base = await shortLinkBase(options.pool, actor.access.tenantId, options.webUrl);
      const rows = await listShortLinks(options.pool, touchpoint.id);
      return reply.send({ items: rows.map((row) => toView(row, base)) });
    });
  };
}

function createRoute(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = { tags, params, body: linkCreate, response: { 201: linkView } };
    app.post(path, { config: { permission: EDIT }, schema }, async (request, reply) => {
      const actor = actorOf(request);
      if (!actor) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const { id, touchpointId } = request.params;
      const row = await transaction(options.pool, async (tx) => {
        const campaign = await findCampaign(tx, actor.access, { id, permission: EDIT, lock: true });
        const touchpoint =
          campaign && (await findTouchpoint(tx, { campaignId: id, id: touchpointId }));
        if (!campaign || !touchpoint) return null;
        const input = { campaign, touchpoint, targetUrl: request.body.target_url };
        return createShortLink(tx, actor, input);
      });
      if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: EDIT });
      const base = await shortLinkBase(options.pool, actor.access.tenantId, options.webUrl);
      return reply.code(201).send(toView(row, base));
    });
  };
}

export function shortLinkRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(listRoute(options));
    await app.register(createRoute(options));
  };
}
