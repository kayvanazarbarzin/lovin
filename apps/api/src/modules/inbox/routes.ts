// Unified inbox API (T-209, PRD §Inbox): reads are scoped by `channels.message.view`; actions are in
// action-routes.ts. Out of scope = 404 + audit, as everywhere.
import type { Access } from '@lavin/authz';
import { activeValues, CANNED_REPLIES_KEY, cannedRepliesSchema, labelIn } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { userLocale } from '../orgs/index.ts';
import { actionRoutes } from './action-routes.ts';
import { conversationSchema, type InboxOptions } from './change.ts';
import {
  findConversation,
  listConversations,
  SEND,
  toConversation,
  VIEW,
} from './conversations.ts';
import { streamInbox } from './stream.ts';
import { threadMessages } from './thread.ts';

const tags = ['inbox'];
const params = z.object({ id: z.guid() });

const listQuery = z.object({
  handled_by: z.enum(['ai', 'human', 'closed']).optional(),
  assignee: z.union([z.enum(['me', 'none']), z.guid()]).optional(),
  team_id: z.guid().optional(),
  tag: z.string().min(1).max(50).optional(),
  provider: z
    .enum(['bale', 'telegram', 'rubika', 'email', 'webchat', 'plugin', 'kavenegar', 'sms_http'])
    .optional(),
  breached: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const messageSchema = z.object({
  id: z.guid(),
  conversation_id: z.guid(),
  direction: z.enum(['in', 'out', 'note']),
  author_type: z.enum(['contact', 'agent', 'ai', 'system']),
  author_id: z.string().nullable(),
  subject: z.string().nullable(),
  body: z.string().nullable(),
  attachments: z.array(z.unknown()),
  created_at: z.string(),
  delivery: z.string().nullable(),
});

const config = { permission: VIEW } as const;

function listRoute(options: InboxOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/inbox/conversations',
      {
        config,
        schema: {
          tags,
          querystring: listQuery,
          response: {
            200: z.object({
              items: z.array(conversationSchema),
              next_cursor: z.string().nullable(),
            }),
          },
        },
      },
      async (request) => {
        const access = request.access as Access;
        const page = await listConversations(options.pool, { access, filters: request.query });
        return { items: page.items.map(toConversation), next_cursor: page.next_cursor };
      },
    );
    app.get('/inbox/stream', { config, schema: { tags } }, async (request, reply) => {
      await streamInbox(options.pool, { request, reply }, request.access as Access);
    });
  };
}

function readRoutes(options: InboxOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/inbox/conversations/:id',
      { config, schema: { tags, params, response: { 200: conversationSchema } } },
      async (request, reply) => {
        const access = request.access as Access;
        const lookup = { access, permission: VIEW, id: request.params.id };
        const row = await findConversation(options.pool, lookup);
        if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
        return reply.header('etag', `"${row.version}"`).send(toConversation(row));
      },
    );
    app.get(
      '/inbox/conversations/:id/messages',
      {
        config,
        schema: {
          tags,
          params,
          querystring: z.object({ after: z.guid().optional() }),
          response: {
            200: z.object({ items: z.array(messageSchema), next_after: z.guid().nullable() }),
          },
        },
      },
      async (request, reply) => {
        const access = request.access as Access;
        const lookup = { access, permission: VIEW, id: request.params.id };
        const row = await findConversation(options.pool, lookup);
        if (!row) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
        const input = { conversationId: row.id, after: request.query.after };
        return threadMessages(options.pool, input);
      },
    );
  };
}

const cannedSchema = z.object({
  items: z.array(z.object({ key: z.string(), title: z.string(), text: z.string() })),
});

function cannedRoutes(options: InboxOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/inbox/canned-replies',
      { config: { permission: SEND }, schema: { tags, response: { 200: cannedSchema } } },
      async (request) => {
        const access = request.access as Access;
        const values = await activeValues(options.pool, access.tenantId, 'prod', [
          CANNED_REPLIES_KEY,
        ]);
        const parsed = cannedRepliesSchema.safeParse(values.get(CANNED_REPLIES_KEY)?.value ?? []);
        const locale = await userLocale(options.pool, access);
        const items = parsed.success ? parsed.data : [];
        return { items: items.map((item) => ({ ...item, title: labelIn(item.title, locale) })) };
      },
    );
  };
}

export function inboxRoutes(options: InboxOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(listRoute(options));
    await app.register(readRoutes(options));
    await app.register(cannedRoutes(options));
    await app.register(actionRoutes(options));
  };
}
