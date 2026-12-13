// /admin/plugins* (T-545, ADR-012 §4): with a tenant-wide `iam.role.manage` grant, list installed
// plugins and this tenant's switch, ask to enable one with chosen permissions (202, waits for a
// second holder), approve or reject that request, and disable a plugin at once.
import { grantsOf } from '@lavin/authz';
import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import {
  approveEnable,
  disablePlugin,
  rejectEnable,
  requestEnable,
  type ChangeOutcome,
  type PluginDirectory,
} from './change.ts';
import type { Caller } from './grant.ts';
import { pluginsView } from './registry.ts';
import * as schema from './schema.ts';

export interface PluginOptions {
  pool: Pool;
  audit: AuditStore;
  /** Keycloak as lavin-admin-api; null when not configured (approval answers 503). */
  directory: PluginDirectory | null;
}

type App = Parameters<FastifyPluginAsyncZod>[0];
const MANAGE = 'iam.role.manage' as const;
const config = { permission: MANAGE };
const tags = ['admin'];
const DENIALS = new Set(['SECOND_APPROVER_REQUIRED', 'REQUEST_NOT_FOUND']);

async function manager(options: PluginOptions, request: FastifyRequest, reply: FastifyReply) {
  const access = request.access;
  if (!access) throw new Error('permission guard did not run');
  const wide = grantsOf(access, MANAGE)?.some((grant) => grant.length === 0) ?? false;
  if (wide && access.userId) return { access, actorId: access.userId, correlationId: request.id };
  await sendDenied(options.audit, request, reply, { status: 403, action: MANAGE });
  return null;
}

function respond(
  options: PluginOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  outcome: ChangeOutcome,
) {
  if (outcome.kind === 'refused') {
    const { status, code } = outcome;
    if (DENIALS.has(code) && (status === 403 || status === 404))
      return sendDenied(options.audit, request, reply, { status, action: MANAGE, code });
    return sendProblem(request, reply, { status, code });
  }
  const code = outcome.status === 'pending_approval' ? 202 : 200;
  return reply.code(code).send({ status: outcome.status, request_id: outcome.requestId });
}

async function removeClient(
  directory: PluginDirectory | null,
  clientId: string,
  log: FastifyBaseLogger,
) {
  // The binding is gone already, so the client's tokens are refused; this only tidies Keycloak.
  await directory?.removePluginClient(clientId).catch((error: unknown) => {
    log.warn({ err: error }, 'plugins: Keycloak client not removed');
  });
}

type Who = (request: FastifyRequest, reply: FastifyReply) => Promise<Caller | null>;

function switchRoutes(app: App, options: PluginOptions, who: Who) {
  const result = { 200: schema.changeResult, 202: schema.changeResult };
  const enable = { tags, params: schema.pluginParams, body: schema.enableInput, response: result };
  app.post(
    '/admin/plugins/:pluginId/enable',
    { config, schema: enable },
    async (request, reply) => {
      const caller = await who(request, reply);
      if (!caller) return reply;
      const input = { pluginId: request.params.pluginId, grant: request.body };
      return respond(options, request, reply, await requestEnable(options.pool, caller, input));
    },
  );
  const disable = { tags, params: schema.pluginParams, response: { 200: schema.changeResult } };
  app.post(
    '/admin/plugins/:pluginId/disable',
    { config, schema: disable },
    async (request, reply) => {
      const caller = await who(request, reply);
      if (!caller) return reply;
      const { outcome, clientId } = await disablePlugin(
        options.pool,
        caller,
        request.params.pluginId,
      );
      if (clientId) await removeClient(options.directory, clientId, request.log);
      return respond(options, request, reply, outcome);
    },
  );
}

function requestRoutes(app: App, options: PluginOptions, who: Who) {
  const decide = { tags, params: schema.requestParams, response: { 200: schema.changeResult } };
  app.post(
    '/admin/plugins/requests/:id/approve',
    { config, schema: decide },
    async (request, reply) => {
      const caller = await who(request, reply);
      if (!caller) return reply;
      const input = { requestId: request.params.id, directory: options.directory };
      return respond(options, request, reply, await approveEnable(options.pool, caller, input));
    },
  );
  app.post(
    '/admin/plugins/requests/:id/reject',
    { config, schema: decide },
    async (request, reply) => {
      const caller = await who(request, reply);
      if (!caller) return reply;
      return respond(
        options,
        request,
        reply,
        await rejectEnable(options.pool, caller, request.params.id),
      );
    },
  );
}

export function pluginRoutes(options: PluginOptions): FastifyPluginAsyncZod {
  const who = (request: FastifyRequest, reply: FastifyReply) => manager(options, request, reply);
  return async (app) => {
    const view = { tags, response: { 200: schema.pluginsView } };
    app.get('/admin/plugins', { config, schema: view }, async (request, reply) => {
      const caller = await who(request, reply);
      if (!caller) return reply;
      return pluginsView(options.pool, caller.access.tenantId);
    });
    switchRoutes(app, options, who);
    requestRoutes(app, options, who);
  };
}
