// Local accounts and sessions under /admin/users (T-347), each with a tenant-wide grant:
// create `iam.user.create`, password `iam.user.update`, status `iam.user.disable`, sessions
// `iam.session.revoke`. Without the Keycloak admin client (lavin-admin-api) they answer 503.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import * as schema from './account-schema.ts';
import {
  createLocalUser,
  resetPassword,
  revokeSessions,
  setAccountStatus,
  type AccountDeps,
  type AccountDirectory,
} from './accounts.ts';
import { sendRefusal, tenantWide, type IamPermission } from './guard.ts';
import type { Caller, Refusal } from './record.ts';
import { userParams } from './user-schema.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
interface Options {
  pool: Pool;
  audit: AuditStore;
  directory: AccountDirectory | null;
}
const tags = ['admin'];

const isRefusal = (value: unknown): value is Refusal =>
  typeof value === 'object' && value !== null && 'kind' in value;

/** The handler's result for a tenant-wide caller; null once a refusal has been sent. */
async function act<T>(
  options: Options,
  context: { request: FastifyRequest; reply: FastifyReply; permission: IamPermission },
  handler: (deps: AccountDeps, caller: Caller) => Promise<T | Refusal>,
): Promise<{ value: T } | null> {
  const { request, reply, permission } = context;
  const caller = await tenantWide(options.audit, request, reply, permission);
  if (!caller) return null;
  if (!options.directory) {
    await sendProblem(request, reply, { status: 503, code: 'DIRECTORY_UNAVAILABLE' });
    return null;
  }
  const result = await handler({ pool: options.pool, directory: options.directory }, caller);
  if (!isRefusal(result)) return { value: result };
  await sendRefusal(options.audit, request, reply, { refusal: result, permission });
  return null;
}

export function accountRoutes(options: Options): FastifyPluginAsyncZod {
  return async (app: App) => {
    createRoute(app, options);
    passwordRoute(app, options);
    statusRoute(app, options);
    revokeRoute(app, options);
  };
}

function createRoute(app: App, options: Options) {
  const routeSchema = { tags, body: schema.newUserBody, response: { 201: schema.newUserResult } };
  const permission = 'iam.user.create';
  app.post(
    '/admin/users',
    { config: { permission }, schema: routeSchema },
    async (request, reply) => {
      const done = await act(options, { request, reply, permission }, (deps, caller) =>
        createLocalUser(deps, caller, request.body),
      );
      return done ? reply.code(201).send(done.value) : reply;
    },
  );
}

function passwordRoute(app: App, options: Options) {
  const routeSchema = {
    tags,
    params: userParams,
    body: schema.passwordInput,
    response: { 200: schema.passwordResult },
  };
  const permission = 'iam.user.update';
  const url = '/admin/users/:id/password';
  app.post(url, { config: { permission }, schema: routeSchema }, async (request, reply) => {
    const done = await act(options, { request, reply, permission }, (deps, caller) =>
      resetPassword(deps, caller, { userId: request.params.id, password: request.body }),
    );
    return done ? done.value : reply;
  });
}

function statusRoute(app: App, options: Options) {
  const routeSchema = {
    tags,
    params: userParams,
    body: schema.statusBody,
    response: { 200: schema.statusResult },
  };
  const permission = 'iam.user.disable';
  const url = '/admin/users/:id/status';
  app.put(url, { config: { permission }, schema: routeSchema }, async (request, reply) => {
    const done = await act(options, { request, reply, permission }, (deps, caller) =>
      setAccountStatus(deps, caller, { userId: request.params.id, status: request.body.status }),
    );
    return done ? done.value : reply;
  });
}

function revokeRoute(app: App, options: Options) {
  const permission = 'iam.session.revoke';
  const url = '/admin/users/:id/sessions/revoke';
  const routeSchema = { tags, params: userParams, response: { 204: z.null() } };
  app.post(url, { config: { permission }, schema: routeSchema }, async (request, reply) => {
    const done = await act(options, { request, reply, permission }, (deps, caller) =>
      revokeSessions(deps, caller, request.params.id),
    );
    return done ? reply.code(204).send(null) : reply;
  });
}
