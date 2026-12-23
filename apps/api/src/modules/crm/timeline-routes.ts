import type { Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import { idParams } from './schema.ts';
import type { CrmOptions } from './options.ts';
import { absent } from './records.ts';
import { DEAL_TIMELINE_TYPES, dealTimeline } from './deal-timeline.ts';
import { CALL_OUTCOMES } from './dialed-calls.ts';
import { LEAD_TIMELINE_TYPES, leadTimeline } from './lead-timeline.ts';
import { TIMELINE_TYPES, contactTimeline } from './timeline.ts';
import {
  decodeTimelineCursor,
  encodeTimelineCursor,
  type TimelineCursor,
} from './timeline-cursor.ts';
import { userLocale } from '../orgs/index.ts';

const types = z.preprocess(
  (value) => (typeof value === 'string' ? value.split(',') : value),
  z.array(z.enum(TIMELINE_TYPES)).max(TIMELINE_TYPES.length).optional(),
);
const query = z.strictObject({
  cursor: z.string().max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  types,
});
const dialedCall = {
  state: z.string().optional(),
  outcome: z.enum(CALL_OUTCOMES).optional(),
  duration_seconds: z.int().optional(),
};
const item = z.object({
  type: z.enum(TIMELINE_TYPES),
  id: z.string(),
  at: z.iso.datetime(),
  summary: z.string().optional(),
  ...dialedCall,
  link: z.string().optional(),
});
const page = z.object({ items: z.array(item), next_cursor: z.string().nullable() });
const pageQuery = z.strictObject({
  cursor: z.string().max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const dealItem = z.object({
  type: z.enum(DEAL_TIMELINE_TYPES),
  id: z.string(),
  at: z.iso.datetime(),
  summary: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  fields: z.array(z.string()).optional(),
  version: z.int().optional(),
  ...dialedCall,
  link: z.string().optional(),
});
const dealPage = z.object({ items: z.array(dealItem), next_cursor: z.string().nullable() });
const leadItem = z.object({
  type: z.enum(LEAD_TIMELINE_TYPES),
  id: z.string(),
  at: z.iso.datetime(),
  summary: z.string().optional(),
  fields: z.array(z.string()).optional(),
  ...dialedCall,
  link: z.string().optional(),
});
const leadPage = z.object({ items: z.array(leadItem), next_cursor: z.string().nullable() });
const LEAD_SCHEMA = {
  tags: ['crm'],
  params: idParams,
  querystring: pageQuery,
  response: { 200: leadPage },
};
const DEAL_SCHEMA = {
  tags: ['crm'],
  params: idParams,
  querystring: pageQuery,
  response: { 200: dealPage },
};

function pageOf<Item extends TimelineCursor>(result: { items: Item[]; hasMore: boolean }) {
  const last = result.items.at(-1);
  const next = result.hasMore && last ? encodeTimelineCursor(last) : null;
  return { items: result.items, next_cursor: next };
}

/** T-579: the deal's own timeline; a deal outside the reader's scope is 404 + audit. */
function dealTimelineRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/deals/:id/timeline',
      { config: { permission: 'crm.deal.view' }, schema: DEAL_SCHEMA },
      async (request, reply) => {
        const access = request.access as Access;
        const dealRef = recordIdOf(access.tenantId, 'deal', request.params.id);
        const deal = dealRef ? await options.crm.get(access, 'deal', dealRef) : null;
        if (!deal || !dealRef) return absent(options, { request, reply }, 'crm.deal.view');
        const cursor = decodeTimelineCursor(request.query.cursor);
        if (cursor === null)
          return sendProblem(request, reply, { status: 400, code: 'VALIDATION_ERROR' });
        const pipeline = {
          key: String(deal.fields['pipeline_key'] ?? ''),
          version: Number(deal.fields['pipeline_version'] ?? 0),
        };
        const result = await dealTimeline(options, access, {
          dealId: request.params.id,
          dealRef,
          pipeline,
          locale: await userLocale(options.pool, access),
          limit: request.query.limit,
          ...(cursor ? { cursor } : {}),
        });
        return pageOf(result);
      },
    );
  };
}

/** T-610: the lead's own timeline; a lead outside the reader's scope is 404 + audit. */
function leadTimelineRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/leads/:id/timeline',
      { config: { permission: 'crm.lead.view' }, schema: LEAD_SCHEMA },
      async (request, reply) => {
        const access = request.access as Access;
        const { id } = request.params;
        const ref = recordIdOf(access.tenantId, 'lead', id);
        const lead = ref ? await options.crm.get(access, 'lead', ref) : null;
        if (!lead || !ref) return absent(options, { request, reply }, 'crm.lead.view');
        const cursor = decodeTimelineCursor(request.query.cursor);
        if (cursor === null)
          return sendProblem(request, reply, { status: 400, code: 'VALIDATION_ERROR' });
        const result = await leadTimeline(options.pool, access, {
          related: { type: 'lead', id, ref },
          limit: request.query.limit,
          ...(cursor ? { cursor } : {}),
        });
        return pageOf(result);
      },
    );
  };
}

export function timelineRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(dealTimelineRoute(options));
    await app.register(leadTimelineRoute(options));
    app.get(
      '/contacts/:id/timeline',
      {
        config: { permission: 'crm.contact.view' },
        schema: { tags: ['crm'], params: idParams, querystring: query, response: { 200: page } },
      },
      async (request, reply) => {
        const access = request.access as Access;
        const contactRef = recordIdOf(access.tenantId, 'contact', request.params.id);
        const contact = contactRef ? await options.crm.get(access, 'contact', contactRef) : null;
        if (!contact || !contactRef) return absent(options, { request, reply }, 'crm.contact.view');
        const cursor = decodeTimelineCursor(request.query.cursor);
        if (cursor === null)
          return sendProblem(request, reply, { status: 400, code: 'VALIDATION_ERROR' });
        const result = await contactTimeline(options.pool, access, {
          contactId: request.params.id,
          contactRef,
          limit: request.query.limit,
          ...(cursor ? { cursor } : {}),
          ...(request.query.types ? { types: request.query.types } : {}),
        });
        return pageOf(result);
      },
    );
  };
}
