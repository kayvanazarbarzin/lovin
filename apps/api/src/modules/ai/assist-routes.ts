// Chat core endpoints (T-306): /ai/reply, /ai/reply/stream (SSE), /ai/summarize, /ai/next-action.
// All need `ai.chat.use`; knowledge is retrieved with the caller's access, and a summarized record
// must be visible to the caller under its own module's view permission (else audited 404).
import type { Access } from '@lavin/authz';
import type { CrmRepository } from '@lavin/crm-adapter';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { timelineDigest } from '../crm/index.ts';
import { conversationDigest } from '../inbox/index.ts';
import { gatewayEmbedder } from '../knowledge/index.ts';
import { caseDigest } from '../support/index.ts';
import {
  citationsOf,
  ground,
  notInSources,
  PROMPTS,
  recordRequest,
  replyRequest,
  traceRefusal,
  type AssistDeps,
} from './assist.ts';
import {
  recordResult,
  replyBody,
  replyResult,
  subjectBody,
  type ReplyBody,
  type Subject,
} from './assist-schema.ts';
import { gatewayProblem, streamReply } from './assist-stream.ts';
import { chatOnce, type AiGateway } from './gateway-chat.ts';

type AssistOptions = AssistDeps & { audit: AuditStore; crm?: CrmRepository | null };
export interface AssistConfig {
  pool: Pool;
  audit: AuditStore;
  /** Unset: the routes answer 503 AI_NOT_CONFIGURED. */
  gateway?: AiGateway | null;
  /** Unset: timeline summaries answer 404 (no CRM). */
  crm?: CrmRepository | null;
}
type App = Parameters<FastifyPluginAsyncZod>[0];
type Exchange = { request: FastifyRequest; reply: FastifyReply };
const config = { permission: 'ai.chat.use' as const };
const tags = ['ai'];
const VIEW_OF = {
  conversation: 'channels.message.view',
  case: 'support.case.view',
  timeline: 'crm.contact.view',
} as const;

function accessOf(request: FastifyRequest): Access {
  if (!request.access) throw new Error('permission guard did not run');
  return request.access;
}

function digestOf(options: AssistOptions, access: Access, subject: Subject) {
  if (subject.type === 'conversation') return conversationDigest(options.pool, access, subject.id);
  if (subject.type === 'case') return caseDigest(options.pool, access, subject.id);
  if (!options.crm) return Promise.resolve(undefined);
  return timelineDigest({ pool: options.pool, crm: options.crm }, access, subject.id);
}

async function answer(options: AssistOptions, exchange: Exchange, body: ReplyBody) {
  const access = accessOf(exchange.request);
  const question = normalizePersian(body.question);
  const grounding = await ground(options, access, question);
  const correlationId = exchange.request.id;
  if (grounding.sources.length === 0) {
    const input = { tenantId: access.tenantId, correlationId, ...grounding };
    const traceId = await traceRefusal(options.pool, input);
    return { answer: notInSources(), grounded: false, citations: [], trace_id: traceId };
  }
  const request = replyRequest(grounding, { question, history: body.history, correlationId });
  try {
    const result = await chatOnce(options.gateway, request);
    return {
      answer: result.text,
      grounded: true,
      citations: citationsOf(grounding.sources),
      trace_id: result.traceId,
      model_version: result.modelVersion,
    };
  } catch (error) {
    return gatewayProblem(exchange, error);
  }
}

async function aboutRecord(
  options: AssistOptions,
  exchange: Exchange,
  input: { promptKey: string; subject: Subject },
) {
  const { request, reply } = exchange;
  const digest = await digestOf(options, accessOf(request), input.subject);
  const action = VIEW_OF[input.subject.type];
  if (digest === undefined)
    return sendDenied(options.audit, request, reply, { status: 404, action });
  const chat = recordRequest(input.promptKey, {
    subjectType: input.subject.type,
    digest: digest || '(empty)',
    correlationId: request.id,
  });
  try {
    const result = await chatOnce(options.gateway, chat);
    return { text: result.text, trace_id: result.traceId, model_version: result.modelVersion };
  } catch (error) {
    return gatewayProblem(exchange, error);
  }
}

const unavailable = async (exchange: Exchange) =>
  sendProblem(exchange.request, exchange.reply, { status: 503, code: 'AI_NOT_CONFIGURED' });

export function assistRoutes(app: App, settings: AssistConfig) {
  const gateway = settings.gateway;
  const options = gateway ? { ...settings, gateway, embed: gatewayEmbedder(gateway) } : null;
  app.post(
    '/ai/reply',
    { config, schema: { tags, body: replyBody, response: { 200: replyResult } } },
    (request, reply) =>
      options ? answer(options, { request, reply }, request.body) : unavailable({ request, reply }),
  );
  app.post('/ai/reply/stream', { config, schema: { tags, body: replyBody } }, (request, reply) =>
    options
      ? streamReply(options, { request, reply }, request.body)
      : unavailable({ request, reply }),
  );
  for (const [path, promptKey] of [
    ['/ai/summarize', PROMPTS.summarize],
    ['/ai/next-action', PROMPTS.nextAction],
  ] as const)
    app.post(
      path,
      { config, schema: { tags, body: subjectBody, response: { 200: recordResult } } },
      (request, reply) =>
        options
          ? aboutRecord(options, { request, reply }, { promptKey, subject: request.body.subject })
          : unavailable({ request, reply }),
    );
}
