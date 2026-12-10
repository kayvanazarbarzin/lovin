// /admin/users* (T-346). The list (the user picker) honours the `iam.user.read` scope; a user's
// bindings are read and changed only with a tenant-wide `iam.role.manage` grant. Also registers
// the group mappings and local-account routes (T-347).
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import type { AuditStore } from '../audit/index.ts';
import { accountRoutes } from './account-routes.ts';
import type { AccountDirectory } from './accounts.ts';
import { findUser, rolesView } from './bindings.ts';
import { groupRoutes } from './group-routes.ts';
import { sendRefusal, tenantWide } from './guard.ts';
import { approveRoles, changeRoles, type ChangeOutcome } from './role-change.ts';
import * as schema from './user-schema.ts';
import { listUsers } from './users.ts';

export interface IamOptions {
  pool: Pool;
  audit: AuditStore;
  /** Keycloak as lavin-admin-api; null when it is not configured (account routes answer 503). */
  directory: AccountDirectory | null;
}

type App = Parameters<FastifyPluginAsyncZod>[0];
const MANAGE = 'iam.role.manage' as const;
const tags = ['admin'];

export function iamRoutes(options: IamOptions): FastifyPluginAsyncZod {
  return async (app) => {
    listRoute(app, options);
    viewRoute(app, options);
    changeRoute(app, options);
    approveRoute(app, options);
    await app.register(groupRoutes(options));
    await app.register(accountRoutes(options));
  };
}

const manager = (options: IamOptions, request: FastifyRequest, reply: FastifyReply) =>
  tenantWide(options.audit, request, reply, MANAGE);

function respond(
  options: IamOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  outcome: ChangeOutcome,
) {
  if (outcome.kind === 'done') {
    const body = { status: outcome.status, request_id: outcome.requestId };
    return reply.code(outcome.status === 'applied' ? 200 : 202).send(body);
  }
  return sendRefusal(options.audit, request, reply, { refusal: outcome, permission: MANAGE });
}

function listRoute(app: App, options: IamOptions) {
  const routeSchema = {
    tags,
    querystring: schema.userListQuery,
    response: { 200: schema.userList },
  };
  const config = { permission: 'iam.user.read' as const };
  app.get('/admin/users', { config, schema: routeSchema }, async (request) => {
    const access = request.access;
    if (!access) throw new Error('permission guard did not run');
    return listUsers(options.pool, access, request.query);
  });
}

function viewRoute(app: App, options: IamOptions) {
  const routeSchema = { tags, params: schema.userParams, response: { 200: schema.rolesView } };
  app.get(
    '/admin/users/:id/roles',
    { config: { permission: MANAGE }, schema: routeSchema },
    async (request, reply) => {
      const caller = await manager(options, request, reply);
      if (!caller) return reply;
      const tenantId = caller.access.tenantId;
      const user = await findUser(options.pool, tenantId, request.params.id);
      if (!user) {
        const refusal = { status: 404, action: MANAGE, code: 'USER_NOT_FOUND' } as const;
        return sendDenied(options.audit, request, reply, refusal);
      }
      const view = await rolesView(options.pool, tenantId, user);
      return reply.header('etag', `"${view.etag}"`).send(view);
    },
  );
}

function changeRoute(app: App, options: IamOptions) {
  const routeSchema = {
    tags,
    params: schema.userParams,
    headers: schema.rolesIfMatch,
    body: schema.rolesBody,
    response: { 200: schema.changeResult, 202: schema.changeResult },
  };
  app.put(
    '/admin/users/:id/roles',
    { config: { permission: MANAGE }, schema: routeSchema },
    async (request, reply) => {
      const caller = await manager(options, request, reply);
      if (!caller) return reply;
      const outcome = await changeRoles(options.pool, caller, {
        userId: request.params.id,
        bindings: request.body.bindings,
        etag: request.headers['if-match'],
      });
      return respond(options, request, reply, outcome);
    },
  );
}

function approveRoute(app: App, options: IamOptions) {
  const routeSchema = {
    tags,
    params: schema.userParams,
    body: schema.approveBody,
    response: { 200: schema.changeResult },
  };
  app.post(
    '/admin/users/:id/roles/approve',
    { config: { permission: MANAGE }, schema: routeSchema },
    async (request, reply) => {
      const caller = await manager(options, request, reply);
      if (!caller) return reply;
      const outcome = await approveRoles(options.pool, caller, {
        userId: request.params.id,
        requestId: request.body.request_id,
      });
      return respond(options, request, reply, outcome);
    },
  );
}
