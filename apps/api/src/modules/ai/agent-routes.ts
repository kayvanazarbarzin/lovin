// Agent tool endpoints (T-308): POST /ai/agent (one model turn → reply, refusal or tool action),
// GET /ai/actions/{id}, POST /ai/actions/{id}/confirm|reject. All need `ai.tool.execute`; an action
// is visible only to the user who asked (else audited 404). Confirm runs the Core API call once:
// a repeated confirm answers the stored outcome; a rejected action cannot be confirmed (409).
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  actionView,
  auditTool,
  decide,
  execute,
  findAction,
  toView,
  type Caller,
} from './actions.ts';
import { agentBody, agentResult, runAgent } from './agent.ts';
import type { AssistConfig } from './assist-routes.ts';
import { gatewayProblem } from './assist-stream.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
type Exchange = { request: FastifyRequest; reply: FastifyReply };
const PERMISSION = 'ai.tool.execute';
const config = { permission: PERMISSION } as const;
const tags = ['ai'];
const params = z.strictObject({ id: z.guid() });

function callerOf(request: FastifyRequest): Caller {
  const { access, principal } = request;
  if (!access || !principal) throw new Error('permission guard did not run');
  const id =
    (principal.kind === 'service' ? principal.clientId : access.userId) ?? principal.subject;
  return { access, correlationId: request.id, actor: { type: principal.kind, id } };
}

const principalOf = (request: FastifyRequest) => ({
  authorization: request.headers.authorization ?? '',
  correlationId: request.id,
});

const notFound = ({ request, reply }: Exchange, options: AssistConfig) =>
  sendDenied(options.audit, request, reply, { status: 404, action: PERMISSION });

async function confirm(app: App, options: AssistConfig, exchange: Exchange & { id: string }) {
  const caller = callerOf(exchange.request);
  const claimed = await decide(options.pool, caller, { id: exchange.id, to: 'executing' });
  if (claimed) {
    const principal = principalOf(exchange.request);
    return toView(await execute(app, { pool: options.pool, caller, principal }, claimed));
  }
  const current = await findAction(options.pool, caller, exchange.id);
  if (!current) return notFound(exchange, options);
  if (current.status === 'rejected')
    return sendProblem(exchange.request, exchange.reply, {
      status: 409,
      code: 'AI_ACTION_REJECTED',
    });
  return toView(current);
}

async function reject(options: AssistConfig, exchange: Exchange & { id: string }) {
  const caller = callerOf(exchange.request);
  const rejected = await decide(options.pool, caller, { id: exchange.id, to: 'rejected' });
  if (rejected) {
    const changes = { tool: rejected.tool };
    await auditTool(options.pool, caller, {
      action: 'ai.tool.reject',
      id: rejected.id,
      outcome: 'success',
      changes,
    });
    return toView(rejected);
  }
  const current = await findAction(options.pool, caller, exchange.id);
  if (!current) return notFound(exchange, options);
  if (current.status !== 'rejected')
    return sendProblem(exchange.request, exchange.reply, {
      status: 409,
      code: 'AI_ACTION_DECIDED',
    });
  return toView(current);
}

function actionRoutes(app: App, options: AssistConfig) {
  const schema = { tags, params, response: { 200: actionView } };
  app.get('/ai/actions/:id', { config, schema }, async (request, reply) => {
    const row = await findAction(options.pool, callerOf(request), request.params.id);
    return row ? toView(row) : notFound({ request, reply }, options);
  });
  app.post('/ai/actions/:id/confirm', { config, schema }, (request, reply) =>
    confirm(app, options, { request, reply, id: request.params.id }),
  );
  app.post('/ai/actions/:id/reject', { config, schema }, (request, reply) =>
    reject(options, { request, reply, id: request.params.id }),
  );
}

export function agentRoutes(app: App, options: AssistConfig) {
  const gateway = options.gateway;
  const schema = { tags, body: agentBody, response: { 200: agentResult } };
  app.post('/ai/agent', { config, schema }, async (request, reply) => {
    if (!gateway) return sendProblem(request, reply, { status: 503, code: 'AI_NOT_CONFIGURED' });
    const deps = { pool: options.pool, gateway };
    const turn = { app, deps, caller: callerOf(request), principal: principalOf(request) };
    try {
      return await runAgent(turn, request.body);
    } catch (error) {
      return gatewayProblem({ request, reply }, error);
    }
  });
  actionRoutes(app, options);
}
