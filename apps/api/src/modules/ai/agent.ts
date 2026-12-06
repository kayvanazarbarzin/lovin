// Agent turn (T-308, AI-007): the model, steered by the registered prompt `ai.agent` after the
// fixed tool rule, answers with a reply or one tool call. A tool call is checked against the
// principal's own permissions first (refused with a reason, audited), then stored as an action:
// high-risk tools stay `pending` until the user confirms; `handoff` runs at once. Every turn has a
// trace row (the gateway's, or the API's for input refused before the model).
import { randomUUID } from 'node:crypto';
import { hasPermission, type Access } from '@lavin/authz';
import { normalizePersian, t } from '@lavin/i18n';
import { readAiRefusalTopics } from '@lavin/settings';
import { z } from 'zod';
import {
  auditTool,
  execute,
  insertAction,
  toView,
  actionView,
  type Caller,
  type Injector,
  type Principal,
} from './actions.ts';
import { traceRefusal, type AssistDeps } from './assist.ts';
import { turn } from './assist-schema.ts';
import { chatOnce } from './gateway-chat.ts';
import { createOutputFilter } from './guard/output.ts';
import { maskedPiiFor, screenTurns } from './prepare.ts';
import {
  agentContext,
  readToolCall,
  toolRule,
  TOOLS,
  type AgentContext,
  type ToolName,
} from './tools.ts';

export const AGENT_PROMPT = 'ai.agent';

export const agentBody = z.strictObject({
  message: z.string().trim().min(1).max(4_000),
  history: z.array(turn).max(20).default([]),
  /** Ids of what the user is looking at; tools take them from here, never from the model. */
  context: agentContext.default({}),
});
export type AgentBody = z.infer<typeof agentBody>;

export const agentResult = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reply'), text: z.string(), trace_id: z.guid() }),
  z.object({
    kind: z.literal('refused'),
    reason: z.string(),
    tool: z.string().nullable(),
    trace_id: z.guid(),
  }),
  z.object({ kind: z.literal('action'), action: actionView, trace_id: z.guid() }),
]);
type AgentResult = z.infer<typeof agentResult>;

export interface AgentTurn {
  app: Injector;
  deps: Pick<AssistDeps, 'pool' | 'gateway'>;
  caller: Caller;
  principal: Principal;
}

async function modelTurn(turnDeps: AgentTurn, body: AgentBody) {
  const { deps, caller } = turnDeps;
  return chatOnce(deps.gateway, {
    promptKey: AGENT_PROMPT,
    correlationId: caller.correlationId,
    messages: [
      { role: 'system', content: toolRule(new Date()) },
      ...body.history,
      { role: 'user', content: normalizePersian(body.message) },
    ],
    trace: { retrieval_ids: [], citations: [], safety_flags: [] },
  });
}

async function checkedReply(deps: AgentTurn['deps'], access: Access, text: string) {
  const filter = createOutputFilter({
    mode: 'free',
    sources: [],
    refusedPhrases: await readAiRefusalTopics(deps.pool, access.tenantId),
    maskedPii: maskedPiiFor(access),
  });
  return (filter.push(text) + filter.end()).trim();
}

/** Why `access` may not have the AI run `tool`, or null when it may. */
function refusalOf(access: Access, tool: ToolName) {
  if (!hasPermission(access, TOOLS[tool].permission)) return 'AI_TOOL_FORBIDDEN';
  if (TOOLS[tool].highRisk && !access.userId) return 'AI_TOOL_NEEDS_USER';
  return null;
}

async function refuse(
  turnDeps: AgentTurn,
  input: { reason: string; tool?: string; traceId: string },
) {
  await auditTool(turnDeps.deps.pool, turnDeps.caller, {
    action: 'ai.tool.propose',
    id: input.traceId,
    outcome: 'denied',
    changes: { tool: input.tool ?? null, tool_refusal: input.reason.toLowerCase() },
  });
  const tool = input.tool ?? null;
  return { kind: 'refused' as const, reason: input.reason, tool, trace_id: input.traceId };
}

type Proposed = Extract<ReturnType<typeof readToolCall>, { kind: 'tool' }>;

/** Stores the permitted call; a high-risk one waits, `handoff` runs now as the principal. */
async function act(turnDeps: AgentTurn, call: Proposed & { id: string; traceId: string }) {
  const { deps, caller } = turnDeps;
  const highRisk = TOOLS[call.tool].highRisk;
  const stored = await insertAction(deps.pool, caller, {
    id: call.id,
    tool: call.tool,
    request: call.request,
    traceId: call.traceId,
    status: highRisk ? 'pending' : 'executing',
  });
  if (highRisk) return stored;
  return execute(turnDeps.app, { pool: deps.pool, caller, principal: turnDeps.principal }, stored);
}

async function refusedInput(turnDeps: AgentTurn, flag: string): Promise<AgentResult> {
  const { access, correlationId } = turnDeps.caller;
  const traceId = await traceRefusal(turnDeps.deps.pool, {
    tenantId: access.tenantId,
    correlationId,
    retrievalIds: [],
    flags: [flag],
  });
  return { kind: 'reply', text: t('ai.refused'), trace_id: traceId };
}

export async function runAgent(turnDeps: AgentTurn, body: AgentBody): Promise<AgentResult> {
  const { deps, caller } = turnDeps;
  const access = caller.access;
  const texts = [body.message, ...body.history.map((item) => item.content)];
  const hit = await screenTurns(deps, access.tenantId, texts);
  if (hit) return refusedInput(turnDeps, hit);
  const answer = await modelTurn(turnDeps, body);
  const traceId = answer.traceId;
  const id = randomUUID();
  const call = readToolCall(answer.text, body.context as AgentContext, id);
  if (call.kind === 'reply')
    return { kind: 'reply', text: await checkedReply(deps, access, call.text), trace_id: traceId };
  if (call.kind === 'invalid') {
    const tool = call.tool ? { tool: call.tool } : {};
    return refuse(turnDeps, { reason: call.reason, traceId, ...tool });
  }
  const reason = refusalOf(access, call.tool);
  if (reason) return refuse(turnDeps, { reason, tool: call.tool, traceId });
  const action = await act(turnDeps, { ...call, id, traceId });
  return { kind: 'action', action: toView(action), trace_id: traceId };
}
