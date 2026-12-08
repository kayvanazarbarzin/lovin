// UI text overrides (T-344). /admin/translations* need a tenant-wide `admin.settings.change` grant
// (as the settings pages); GET /translations/{locale} gives every signed-in user the tenant's
// overrides of their language, which the web merges into the bundle on each page load.
import { grantsOf } from '@lavin/authz';
import { isMessageKey } from '@lavin/i18n';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { listTranslations } from './listing.ts';
import * as schema from './schema.ts';
import { normalizeText, revertOverride, saveOverride, type Outcome } from './service.ts';
import type { TranslationCache } from './store.ts';

export interface TranslationOptions {
  pool: Pool;
  audit: AuditStore;
  cache: TranslationCache;
}

type App = Parameters<FastifyPluginAsyncZod>[0];
const PERMISSION = 'admin.settings.change' as const;
const config = { permission: PERMISSION };
const problems = { tags: ['admin'] };

export function translationRoutes(options: TranslationOptions): FastifyPluginAsyncZod {
  return async (app) => {
    overridesRoute(app, options);
    listRoute(app, options);
    changeRoutes(app, options);
  };
}

/** The caller when the grant is tenant-wide and belongs to a user; otherwise an audited 403. */
async function admin(options: TranslationOptions, request: FastifyRequest, reply: FastifyReply) {
  const access = request.access;
  if (!access) throw new Error('permission guard did not run');
  const tenantWide = grantsOf(access, PERMISSION)?.some((grant) => grant.length === 0) ?? false;
  if (!tenantWide || !access.userId) {
    await sendDenied(options.audit, request, reply, { status: 403, action: PERMISSION });
    return null;
  }
  return { access, actorId: access.userId, correlationId: request.id };
}

function overridesRoute(app: App, options: TranslationOptions) {
  const routeSchema = {
    tags: ['i18n'],
    params: schema.localeParams,
    response: { 200: schema.overrides },
  };
  app.get(
    '/translations/:locale',
    { config: { permission: 'authenticated' }, schema: routeSchema },
    async (request) => {
      const tenantId = request.access?.tenantId;
      if (!tenantId) throw new Error('permission guard did not run');
      return options.cache.overrides(tenantId, request.params.locale);
    },
  );
}

function listRoute(app: App, options: TranslationOptions) {
  const routeSchema = {
    ...problems,
    querystring: schema.listQuery,
    response: { 200: schema.listResult },
  };
  app.get('/admin/translations', { config, schema: routeSchema }, async (request, reply) => {
    const caller = await admin(options, request, reply);
    if (!caller) return reply;
    return listTranslations(options.pool, caller.access.tenantId, request.query);
  });
}

function changeRoutes(app: App, options: TranslationOptions) {
  const base = {
    ...problems,
    params: schema.entryParams,
    headers: schema.ifMatch,
    response: { 200: schema.entry },
  };
  const deps = { pool: options.pool, cache: options.cache };
  app.put(
    '/admin/translations/:locale/:key',
    { config, schema: { ...base, body: schema.changeBody } },
    async (request, reply) => {
      const caller = await admin(options, request, reply);
      if (!caller) return reply;
      const { locale, key } = request.params;
      if (!isMessageKey(key)) return unknownKey(request, reply);
      const target = { locale, key, expected: request.headers['if-match'] };
      const text = normalizeText(request.body.text);
      return respond(request, reply, await saveOverride(deps, caller, target, text));
    },
  );
  app.delete(
    '/admin/translations/:locale/:key',
    { config, schema: base },
    async (request, reply) => {
      const caller = await admin(options, request, reply);
      if (!caller) return reply;
      const { locale, key } = request.params;
      if (!isMessageKey(key)) return unknownKey(request, reply);
      const target = { locale, key, expected: request.headers['if-match'] };
      return respond(request, reply, await revertOverride(deps, caller, target));
    },
  );
}

const unknownKey = (request: FastifyRequest, reply: FastifyReply) =>
  sendProblem(request, reply, { status: 404, code: 'TRANSLATION_KEY_UNKNOWN' });

function respond(request: FastifyRequest, reply: FastifyReply, outcome: Outcome) {
  if (outcome.kind === 'done')
    return reply.header('etag', `"${outcome.entry.version}"`).send(outcome.entry);
  return sendProblem(request, reply, outcome);
}
