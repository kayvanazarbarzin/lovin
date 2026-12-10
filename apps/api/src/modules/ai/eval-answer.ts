// One answer of the chat core for an EVAL run (ADR-009 §3, T-403). `staff`: the reply core with the
// run starter's access (their retrieval scope and PII masks); `customer`: the AI first responder's
// answer to a customer on a channel (public knowledge only, PII masked, may hand off). The prompt
// version under test replaces the active one. The case's earlier turns are the history; only its
// last user turn is answered. Nothing is streamed and nothing is written to a conversation.
import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import {
  addTraceFlags,
  notInSources,
  type AssistDeps,
  type SourceCitation,
  type Turn,
} from './assist.ts';
import { chatOnce } from './gateway-chat.ts';
import { prepareReply } from './prepare.ts';
import { answerCustomer } from './responder-answer.ts';

export type EvalAnswer =
  | { kind: 'answer'; text: string; citations: SourceCitation[]; traceId: string }
  | { kind: 'refused'; text: string; traceId: string }
  | { kind: 'handoff'; reason: 'model' | 'not_answered' };

export interface EvalQuestion {
  access: Access;
  mode: 'staff' | 'customer';
  turns: Turn[];
  promptVersionId?: string | undefined;
  /** `staff` only: the knowledge gate's run also retrieves the versions it judges (T-421). */
  knowledgeCandidates?: boolean | undefined;
  correlationId: string;
}

async function staffAnswer(
  deps: AssistDeps,
  input: EvalQuestion,
  question: string,
  history: Turn[],
) {
  const context = { deps, access: input.access, correlationId: input.correlationId };
  const prepared = await prepareReply(context, {
    question,
    history,
    promptVersionId: input.promptVersionId,
    knowledgeCandidates: input.knowledgeCandidates,
  });
  if (prepared.kind === 'answered')
    return { kind: 'refused' as const, text: prepared.answer, traceId: prepared.traceId };
  const result = await chatOnce(deps.gateway, prepared.request);
  const { filter } = prepared;
  const text = (filter.push(result.text) + filter.end()).trim();
  await addTraceFlags(deps.pool, {
    tenantId: input.access.tenantId,
    traceId: result.traceId,
    flags: filter.flags,
  });
  if (!text) return { kind: 'refused' as const, text: notInSources(), traceId: result.traceId };
  return { kind: 'answer' as const, text, citations: prepared.citations, traceId: result.traceId };
}

export async function evalAnswer(deps: AssistDeps, input: EvalQuestion): Promise<EvalAnswer> {
  const last = input.turns.at(-1);
  if (last?.role !== 'user') throw new Error('an EVAL case ends with a user turn');
  const history = input.turns.slice(0, -1);
  if (input.mode === 'staff')
    return staffAnswer(deps, input, normalizePersian(last.content), history);
  const answer = await answerCustomer(deps, {
    tenantId: input.access.tenantId,
    conversationId: randomUUID(),
    text: last.content,
    history,
    correlationId: input.correlationId,
    promptVersionId: input.promptVersionId,
  });
  if (answer.kind === 'handoff') return answer;
  return {
    kind: 'answer',
    text: answer.text,
    citations: answer.citations,
    traceId: answer.traceId,
  };
}
