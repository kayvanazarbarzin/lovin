// The AI first responder's model calls (T-309, AI-008). It answers as a service principal: no user,
// so retrieval sees `public` tenant-wide knowledge only (T-305), and every PII kind is masked in the
// answer, since the reader is the customer. The T-306/T-307 chat core and guardrails apply as they do
// for staff; a fixed rule lets the model ask for a human with the `handoff` tool instead of a reply.
import { randomUUID } from 'node:crypto';
import { emptyAccess, type Access } from '@lavin/authz';
import { normalizePersian, t } from '@lavin/i18n';
import {
  addTraceFlags,
  PROMPTS,
  type AssistDeps,
  type SourceCitation,
  type Turn,
} from './assist.ts';
import { chatOnce, type ChatRequest } from './gateway-chat.ts';
import { prepareRecord, prepareReply } from './prepare.ts';
import { readToolCall } from './tools.ts';

export type Answer =
  | { kind: 'reply'; text: string; traceId: string; citations: SourceCitation[] }
  | { kind: 'handoff'; reason: 'model' | 'not_answered' };

const MASKED = { phone: 'mask', email: 'mask', national_id: 'mask' } as const;

/** The responder's principal: may use the chat core, sees public knowledge, reads no PII. */
export function responderAccess(tenantId: string): Access {
  return {
    ...emptyAccess(tenantId),
    grants: { 'ai.chat.use': [[]] },
    redactions: { 'crm.contact': MASKED },
  };
}

const HANDOFF_RULE = {
  role: 'system' as const,
  content:
    'You answer a customer in a chat on behalf of the company. When the customer needs a person, ' +
    'or the sources do not answer the question, reply with this JSON only and nothing else: ' +
    '{"tool": "handoff", "arguments": {"reason": "<short reason>"}}',
};

function withHandoffRule(request: ChatRequest): ChatRequest {
  const [rule, ...rest] = request.messages;
  return { ...request, messages: rule ? [rule, HANDOFF_RULE, ...rest] : rest };
}

function asksForHuman(raw: string, conversationId: string) {
  if (!raw.includes('handoff')) return false;
  const call = readToolCall(raw, { conversation_id: conversationId }, randomUUID());
  return call.kind === 'tool' && call.tool === 'handoff';
}

function withSources(text: string, titles: string[]) {
  const lines = titles.map((title, index) => `[${index + 1}] ${title}`);
  return `${text}\n\n${t('ai.sources')}\n${lines.join('\n')}`;
}

/** A cited answer to the customer's message, or why a human should answer instead. */
export async function answerCustomer(
  deps: AssistDeps,
  input: {
    tenantId: string;
    conversationId: string;
    text: string;
    history: Turn[];
    correlationId: string;
    /** EVAL runs (T-403): the prompt version under test instead of the active one. */
    promptVersionId?: string | undefined;
    /** A live conversation (T-524): its channel and team, so the answer may be sampled. */
    production?: { channel: string; teamId?: string | undefined };
  },
): Promise<Answer> {
  const context = {
    deps,
    access: responderAccess(input.tenantId),
    correlationId: input.correlationId,
  };
  const question = normalizePersian(input.text);
  const prepared = await prepareReply(context, {
    question,
    history: input.history,
    promptVersionId: input.promptVersionId,
    routingKey: input.conversationId,
  });
  if (prepared.kind === 'answered') return { kind: 'handoff', reason: 'not_answered' };
  const request = { ...withHandoffRule(prepared.request), context: input.production };
  const raw = await chatOnce(deps.gateway, request);
  if (asksForHuman(raw.text, input.conversationId)) return { kind: 'handoff', reason: 'model' };
  const { filter } = prepared;
  const text = (filter.push(raw.text) + filter.end()).trim();
  await addTraceFlags(deps.pool, {
    tenantId: input.tenantId,
    traceId: raw.traceId,
    flags: filter.flags,
  });
  if (!text) return { kind: 'handoff', reason: 'not_answered' };
  const titles = prepared.citations.map((citation) => citation.title);
  const reply = withSources(text, titles);
  return { kind: 'reply', text: reply, traceId: raw.traceId, citations: prepared.citations };
}

/** Summary of the transcript for the agent who takes over; null when the model cannot make one. */
export async function summarizeForAgent(
  deps: AssistDeps,
  input: { tenantId: string; transcript: string; correlationId: string },
) {
  const context = {
    deps,
    access: responderAccess(input.tenantId),
    correlationId: input.correlationId,
  };
  const record = {
    promptKey: PROMPTS.summarize,
    subjectType: 'conversation',
    digest: input.transcript,
  };
  try {
    const { request, filter } = await prepareRecord(context, record);
    const raw = await chatOnce(deps.gateway, request);
    const text = (filter.push(raw.text) + filter.end()).trim();
    await addTraceFlags(deps.pool, {
      tenantId: input.tenantId,
      traceId: raw.traceId,
      flags: filter.flags,
    });
    return text || null;
  } catch {
    // No summary (gateway down, prompt not active): the handoff still happens, with the transcript.
    return null;
  }
}
