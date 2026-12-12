import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { agentRoutes } from './agent-routes.ts';
import { assistRoutes, type AssistConfig } from './assist-routes.ts';
import * as registry from './registry.ts';
import type { EvalRunStarter } from './release-propose.ts';
import { releaseRoutes } from './release-routes.ts';
import { usageRoutes } from './usage.ts';
import { findPrompt, listPrompts } from './repo.ts';
import {
  draftBody,
  draftPatch,
  idParams,
  listQuery,
  promptDetail,
  promptVersion,
  type PromptDetail,
} from './schema.ts';

export type AiOptions = AssistConfig & {
  /** EVAL gate for activation (T-406); server.ts passes the eval module's check. */
  activationGate: registry.ActivationGate;
  /** The eval module's run starter for release golden-set runs (T-407), also from server.ts. */
  startEvalRun: EvalRunStarter;
};

type App = Parameters<FastifyPluginAsyncZod>[0];
type Step = (pool: Pool, caller: registry.Caller, target: registry.Target) => Promise<PromptDetail>;
type Permission = `${string}.${string}.${string}`;
const PATH = '/ai/prompts';
const VIEW = 'ai.prompt.view';
const EDIT = 'ai.prompt.edit';
const PUBLISH = 'ai.prompt.publish';
const tags = ['ai'];

async function act<T>(
  audit: AuditStore,
  exchange: { request: FastifyRequest; reply: FastifyReply },
  complete: (caller: registry.Caller, permission: string) => Promise<T>,
): Promise<T | undefined> {
  const { request, reply } = exchange;
  const access = request.access;
  const permission = request.routeOptions.config.permission ?? EDIT;
  try {
    if (!access?.userId) throw new registry.PromptError(403, 'AUTHZ_DENIED');
    const caller = { access, userId: access.userId, correlationId: request.id };
    return await complete(caller, permission);
  } catch (error) {
    if (!(error instanceof registry.PromptError)) throw error;
    const { status, code } = error;
    if (status === 409) await sendProblem(request, reply, { status, code });
    else await sendDenied(audit, request, reply, { status, code, action: permission });
    return undefined;
  }
}

function reads(app: App, options: AiOptions) {
  app.get(
    PATH,
    {
      config: { permission: VIEW },
      schema: { tags, querystring: listQuery, response: { 200: promptVersion.array() } },
    },
    (request) => {
      if (!request.access) throw new Error('permission guard did not run');
      return listPrompts(options.pool, request.access, request.query.key);
    },
  );
  app.get(
    PATH + '/:id',
    {
      config: { permission: VIEW },
      schema: { tags, params: idParams, response: { 200: promptDetail } },
    },
    async (request, reply) => {
      if (!request.access) throw new Error('permission guard did not run');
      const row = await findPrompt(options.pool, request.access, request.params.id, VIEW);
      return row ?? sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
    },
  );
}

function drafts(app: App, options: AiOptions) {
  app.post(
    PATH,
    {
      config: { permission: EDIT },
      schema: { tags, body: draftBody, response: { 201: promptDetail } },
    },
    async (request, reply) => {
      const row = await act(options.audit, { request, reply }, (caller) =>
        registry.createDraft(options.pool, caller, request.body),
      );
      return row ? reply.code(201).send(row) : reply;
    },
  );
  app.patch(
    PATH + '/:id',
    {
      config: { permission: EDIT },
      schema: { tags, params: idParams, body: draftPatch, response: { 200: promptDetail } },
    },
    async (request, reply) => {
      const row = await act(options.audit, { request, reply }, (caller, permission) =>
        registry.editDraft(
          options.pool,
          caller,
          { id: request.params.id, permission },
          request.body,
        ),
      );
      return row ? reply.send(row) : reply;
    },
  );
}

function removal(app: App, options: AiOptions) {
  app.delete(
    PATH + '/:id',
    {
      config: { permission: EDIT },
      schema: { tags, params: idParams, response: { 204: z.null() } },
    },
    async (request, reply) => {
      const row = await act(options.audit, { request, reply }, (caller, permission) =>
        registry.removeDraft(options.pool, caller, { id: request.params.id, permission }),
      );
      return row ? reply.code(204).send(null) : reply;
    },
  );
}

function step(
  app: App,
  options: AiOptions,
  route: { name: string; permission: Permission; run: Step },
) {
  app.post(
    `${PATH}/:id/${route.name}`,
    {
      config: { permission: route.permission },
      schema: { tags, params: idParams, response: { 200: promptDetail } },
    },
    async (request, reply) => {
      const row = await act(options.audit, { request, reply }, (caller, permission) =>
        route.run(options.pool, caller, { id: request.params.id, permission }),
      );
      return row ? reply.send(row) : reply;
    },
  );
}

export function aiRoutes(options: AiOptions): FastifyPluginAsyncZod {
  return async (app) => {
    reads(app, options);
    drafts(app, options);
    removal(app, options);
    step(app, options, { name: 'submit', permission: EDIT, run: registry.submitDraft });
    const activate: Step = (pool, caller, target) =>
      registry.activate(pool, caller, target, options.activationGate);
    step(app, options, { name: 'activate', permission: PUBLISH, run: activate });
    step(app, options, { name: 'rollback', permission: PUBLISH, run: registry.rollback });
    releaseRoutes(app, options);
    assistRoutes(app, options);
    agentRoutes(app, options);
    usageRoutes(app, options);
  };
}
