// The caller's own notifications and channel preferences (T-122). Any signed-in user may call
// these, but only for their own profile: the owner comes from `request.access`, never the input.
// Callers without a profile (service clients) are refused.
import type { Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { problemSchema } from '../../problem.ts';
import { userLocale } from '../orgs/index.ts';
import type { AuditStore } from '../audit/index.ts';
import { listNotifications, markRead, streamNotifications, type Owner } from './inbox.ts';
import { CHANNELS, preferenceSchema, readPreferences, writePreferences } from './preferences.ts';

export interface NotifyOptions {
  pool: Pool;
  audit: AuditStore;
}

const config = { permission: 'authenticated' as const };
const tags = ['notifications'];
const notification = z.object({
  id: z.guid(),
  template: z.string(),
  params: z.record(z.string(), z.string()),
  subject: z.string(),
  text: z.string(),
  read_at: z.string().nullable(),
  created_at: z.string(),
});
const preferences = z.object({
  items: z
    .array(preferenceSchema)
    .min(1)
    .max(CHANNELS.length)
    .refine((items) => new Set(items.map((item) => item.channel)).size === items.length, {
      message: 'each channel at most once',
    })
    .refine((items) => items.every((item) => item.channel === 'bale' || item.address === null), {
      message: 'address is only for bale',
    })
    .refine(
      (items) => items.every((item) => item.channel !== 'bale' || !item.enabled || item.address),
      {
        message: 'bale needs a chat id',
      },
    ),
});

function ownerOf(request: FastifyRequest): Owner | null {
  const access = request.access;
  if (!access) throw new Error('authentication hook did not run');
  return access.userId ? { tenantId: access.tenantId, userId: access.userId } : null;
}

function refuse(options: NotifyOptions, request: FastifyRequest, reply: FastifyReply) {
  return sendDenied(options.audit, request, reply, { status: 403, action: 'notify.own.view' });
}

type App = Parameters<FastifyPluginAsyncZod>[0];

function inboxRoutes(app: App, options: NotifyOptions) {
  app.get(
    '/notifications',
    {
      config,
      schema: {
        tags,
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          unread: z.stringbool().default(false),
        }),
        response: { 200: z.object({ items: z.array(notification) }), 403: problemSchema },
      },
    },
    async (request, reply) => {
      const owner = ownerOf(request);
      if (!owner) return refuse(options, request, reply);
      const locale = await userLocale(options.pool, request.access as Access);
      return { items: await listNotifications(options.pool, owner, request.query, locale) };
    },
  );
  app.get('/notifications/stream', { config, schema: { tags } }, async (request, reply) => {
    const owner = ownerOf(request);
    if (!owner) return refuse(options, request, reply);
    await streamNotifications(options.pool, request, reply, owner);
    return reply;
  });
}

function readRoute(app: App, options: NotifyOptions) {
  app.post(
    '/notifications/:id/read',
    {
      config,
      schema: {
        tags,
        params: z.object({ id: z.guid() }),
        response: { 204: z.null(), 403: problemSchema, 404: problemSchema },
      },
    },
    async (request, reply) => {
      const owner = ownerOf(request);
      if (!owner) return refuse(options, request, reply);
      if (!(await markRead(options.pool, owner, request.params.id)))
        return sendDenied(options.audit, request, reply, {
          status: 404,
          action: 'notify.own.read',
        });
      return reply.code(204).send(null);
    },
  );
}

function preferenceRoutes(app: App, options: NotifyOptions) {
  const response = { 200: preferences, 400: problemSchema, 403: problemSchema };
  app.get(
    '/me/notification-preferences',
    { config, schema: { tags, response } },
    async (request, reply) => {
      const owner = ownerOf(request);
      if (!owner) return refuse(options, request, reply);
      return { items: await readPreferences(options.pool, owner.userId) };
    },
  );
  app.put(
    '/me/notification-preferences',
    { config, schema: { tags, body: preferences, response } },
    async (request, reply) => {
      const owner = ownerOf(request);
      if (!owner) return refuse(options, request, reply);
      return { items: await writePreferences(options.pool, owner, request.body.items) };
    },
  );
}

export function notifyRoutes(options: NotifyOptions): FastifyPluginAsyncZod {
  return async (app) => {
    inboxRoutes(app, options);
    readRoute(app, options);
    preferenceRoutes(app, options);
  };
}
