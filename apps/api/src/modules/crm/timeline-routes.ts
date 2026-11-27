import type { Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import { idParams } from './schema.ts';
import type { CrmOptions } from './options.ts';
import { absent } from './records.ts';
import {
  TIMELINE_TYPES,
  contactTimeline,
  decodeTimelineCursor,
  encodeTimelineCursor,
} from './timeline.ts';

const types = z.preprocess(
  (value) => (typeof value === 'string' ? value.split(',') : value),
  z.array(z.enum(TIMELINE_TYPES)).max(TIMELINE_TYPES.length).optional(),
);
const query = z.strictObject({
  cursor: z.string().max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  types,
});
const item = z.object({
  type: z.enum(TIMELINE_TYPES),
  id: z.string(),
  at: z.iso.datetime(),
  summary: z.string().optional(),
  link: z.string(),
});
const page = z.object({ items: z.array(item), next_cursor: z.string().nullable() });

export function timelineRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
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
        const last = result.items.at(-1);
        return {
          items: result.items,
          next_cursor: result.hasMore && last ? encodeTimelineCursor(last) : null,
        };
      },
    );
  };
}
