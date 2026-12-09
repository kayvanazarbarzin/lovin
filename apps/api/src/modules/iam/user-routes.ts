// /admin/users* (T-346). The list (the user picker) honours the `iam.user.read` scope; a user's
// bindings are read and changed only with a tenant-wide `iam.role.manage` grant.
import { grantsOf } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import type { Caller } from './binding-store.ts';
import { findUser, rolesView } from './bindings.ts';
import { approveRoles, changeRoles, type ChangeOutcome } from './role-change.ts';
import * as schema from './user-schema.ts';
import { listUsers } from './users.ts';

export interface IamOptions {
  pool: Pool;
  audit: AuditStore;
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
  };
}

/** The caller when their `iam.role.manage` grant is tenant-wide; otherwise an audited 403. */
async function manager(options: IamOptions, request: FastifyRequest, reply: FastifyReply) {
  const access = request.access;
  if (!access) throw new Error('permission guard did not run');
  const tenantWide = grantsOf(access, MANAGE)?.some((grant) => grant.length === 0) ?? false;
  if (!tenantWide || !access.userId) {
    await sendDenied(options.audit, request, reply, { status: 403, action: MANAGE });
    return null;
  }
  const caller: Caller = { access, actorId: access.userId, correlationId: request.id };
  return caller;
}

async function respond(
  options: IamOptions,
  request: FastifyRequest,
  reply: FastifyReply,
  outcome: ChangeOutcome,
) {
  if (outcome.kind === 'done') {
    const body = { status: outcome.status, request_id: outcome.requestId };
    return reply.code(outcome.status === 'applied' ? 200 : 202).send(body);
  }
  // A user of another tenant is out of scope: 404 with a denied audit row, as a missing grant.
  if (outcome.status === 403 || outcome.code === 'USER_NOT_FOUND') {
    const status = outcome.status === 403 ? 403 : 404;
    return sendDenied(options.audit, request, reply, {
      status,
      action: MANAGE,
      code: outcome.code,
    });
  }
  return sendProblem(request, reply, outcome);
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
