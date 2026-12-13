// POST /eval/internal/answer (ADR-009 §3, T-403): the eval-service's `local_chat`, `channel_stub` and
// `call_analysis` (T-523: the call analysis prompt's labels of a synthetic call, as text) targets. Accepted only from service client `lavin-eval-service` and only for a `running` run of
// the token's tenant. `local_chat` answers with the run starter's access (who must still have
// `ai.chat.use`), `channel_stub` as the channel responder; both use the run's prompt version under
// test. The service never chooses the user or the version: both come from the run row. A knowledge
// gate run (T-421) also retrieves the document versions waiting for its verdict.
import { hasPermission, loadAccess, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import {
  analyzeCall,
  callLabelsText,
  evalAnswer,
  GatewayError,
  type AssistDeps,
} from '../ai/index.ts';
import { chunkContents } from '../knowledge/index.ts';
import { turn } from './cases.ts';
import type { EvalOptions } from './options.ts';

export const EVAL_CLIENT = 'lavin-eval-service';
const ACTION = 'eval.run.answer';
const MODES = { local_chat: 'staff', channel_stub: 'customer', call_analysis: 'call' } as const;

const answerBody = z.object({
  run_id: z.guid(),
  turns: z
    .array(turn)
    .min(1)
    .max(20)
    .refine((turns) => turns.at(-1)?.role === 'user', { message: 'last_turn_not_user' }),
});

const citation = z.object({
  chunk_id: z.guid(),
  document_id: z.guid(),
  doc_version: z.int(),
  title: z.string(),
  /** The cited chunk's text, for the Faithfulness judge (T-404). */
  content: z.string(),
});
const answerView = z.object({
  kind: z.enum(['answer', 'refused', 'handoff']),
  text: z.string(),
  citations: z.array(citation),
  handoff_reason: z.enum(['model', 'not_answered']).nullable(),
  trace: z
    .object({
      id: z.guid(),
      model_version: z.string(),
      prompt_version_id: z.guid().nullable(),
      duration_ms: z.int().nullable(),
      safety_flags: z.array(z.string()),
      /** Input + output tokens, counted in the run budget (T-405). */
      tokens: z.int(),
    })
    .nullable(),
});

interface RunRow {
  status: string;
  target: { adapter: string; prompt_version_id?: string };
  knowledge_candidates: boolean;
  keycloak_sub: string;
}

async function runOf(options: EvalOptions, input: { runId: string; tenantId: string }) {
  const { rows } = await options.pool.query<RunRow>(
    `SELECT r.status, r.target, r.knowledge_candidates, p.keycloak_sub
       FROM eval.run r JOIN orgs.user_profile p ON p.id = r.started_by
      WHERE r.id = $1 AND r.tenant_id = $2`,
    [input.runId, input.tenantId],
  );
  return rows[0];
}

async function traceOf(options: EvalOptions, input: { id: string; tenantId: string }) {
  const { rows } = await options.pool.query<z.output<typeof answerView>['trace'] & object>(
    `SELECT id, model_version, prompt_version_id, duration_ms, safety_flags,
            coalesce(input_tokens, 0) + coalesce(output_tokens, 0) AS tokens
       FROM aiml.response_trace WHERE id = $1 AND tenant_id = $2`,
    [input.id, input.tenantId],
  );
  return rows[0] ?? null;
}

async function starterAccess(options: EvalOptions, input: { run: RunRow; tenantId: string }) {
  const principal = { kind: 'user' as const, subject: input.run.keycloak_sub, groups: [] };
  return loadAccess(options.pool, { ...principal, tenantId: input.tenantId });
}

type Question = {
  run: RunRow;
  access: Access;
  turns: z.output<typeof turn>[];
  correlationId: string;
};

/** `call_analysis`: the last user turn is the call's (redacted) transcript. */
async function callAnswer(options: EvalOptions & { assist: AssistDeps }, input: Question) {
  const result = await analyzeCall(options.assist.gateway, {
    text: input.turns.at(-1)?.content ?? '',
    correlationId: input.correlationId,
    promptVersionId: input.run.target.prompt_version_id,
  });
  const trace = await traceOf(options, { id: result.traceId, tenantId: input.access.tenantId });
  const text = callLabelsText(result);
  return { kind: 'answer' as const, text, citations: [], handoff_reason: null, trace };
}

async function answer(options: EvalOptions & { assist: AssistDeps }, input: Question) {
  const mode = MODES[input.run.target.adapter as keyof typeof MODES];
  if (mode === 'call') return callAnswer(options, input);
  const result = await evalAnswer(options.assist, {
    access: input.access,
    mode,
    turns: input.turns,
    promptVersionId: input.run.target.prompt_version_id,
    knowledgeCandidates: input.run.knowledge_candidates,
    correlationId: input.correlationId,
  });
  if (result.kind === 'handoff')
    return {
      kind: 'handoff' as const,
      text: '',
      citations: [],
      handoff_reason: result.reason,
      trace: null,
    };
  const trace = await traceOf(options, { id: result.traceId, tenantId: input.access.tenantId });
  const cited = result.kind === 'answer' ? result.citations : [];
  const ids = cited.map((item) => item.chunk_id);
  const contents = await chunkContents(options.pool, input.access, ids);
  const citations = cited.map((item) => ({ ...item, content: contents.get(item.chunk_id) ?? '' }));
  return { kind: result.kind, text: result.text, citations, handoff_reason: null, trace };
}

export function answerRoute(options: EvalOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'authenticated' } as const;
    const schema = { tags: ['eval'], body: answerBody, response: { 200: answerView } };
    app.post('/eval/internal/answer', { config, schema }, async (request, reply) => {
      const principal = request.principal;
      if (principal?.kind !== 'service' || principal.clientId !== EVAL_CLIENT)
        return sendDenied(options.audit, request, reply, { status: 403, action: ACTION });
      const { assist } = options;
      if (!assist) return sendProblem(request, reply, { status: 503, code: 'AI_NOT_CONFIGURED' });
      const tenantId = principal.tenantId;
      const run = await runOf(options, { runId: request.body.run_id, tenantId });
      if (!run) return sendDenied(options.audit, request, reply, { status: 404, action: ACTION });
      if (run.status !== 'running' || !(run.target.adapter in MODES))
        return sendProblem(request, reply, { status: 409, code: 'RUN_NOT_ANSWERABLE' });
      const access = await starterAccess(options, { run, tenantId });
      if (
        MODES[run.target.adapter as keyof typeof MODES] === 'staff' &&
        !hasPermission(access, 'ai.chat.use')
      )
        return sendProblem(request, reply, { status: 409, code: 'STARTER_CANNOT_CHAT' });
      try {
        const turns = request.body.turns;
        return await answer(
          { ...options, assist },
          { run, access, turns, correlationId: request.id },
        );
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        return sendProblem(request, reply, { status: error.status, code: error.code });
      }
    });
  };
}
