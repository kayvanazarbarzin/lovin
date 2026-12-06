'use server';
// BFF actions of the inbox assist panel (T-310). The API checks `ai.chat.use` / `ai.tool.execute`,
// the conversation's scope and the action's owner; these check the shape and forward.
import type {
  ActionView,
  AgentResult,
  RecordResult,
  ReplyRequest,
  ReplyResult,
} from '../../../features/ai/assist-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

export async function aboutConversation(
  kind: 'summarize' | 'next-action',
  id: string,
): Promise<Outcome<RecordResult>> {
  if (!UUID.test(id) || (kind !== 'summarize' && kind !== 'next-action')) return invalid;
  return callApi(`/ai/${kind}`, post({ subject: { type: 'conversation', id } }));
}

export async function suggestReply(input: ReplyRequest): Promise<Outcome<ReplyResult>> {
  const turns = Array.isArray(input.history) ? input.history : [];
  const valid = turns.length <= 20 && turns.every((turn) => text(turn.content, 8_000));
  if (!text(input.question, 4_000) || !valid) return invalid;
  return callApi('/ai/reply', post({ question: input.question, history: turns }));
}

export async function askAgent(input: {
  message: string;
  conversationId: string;
  boardId: string | null;
}): Promise<Outcome<AgentResult>> {
  if (!text(input.message, 4_000) || !UUID.test(input.conversationId)) return invalid;
  if (input.boardId !== null && !UUID.test(input.boardId)) return invalid;
  const context = {
    conversation_id: input.conversationId,
    ...(input.boardId ? { board_id: input.boardId } : {}),
  };
  return callApi('/ai/agent', post({ message: input.message, context }));
}

export async function decideAction(
  id: string,
  decision: 'confirm' | 'reject',
): Promise<Outcome<ActionView>> {
  if (!UUID.test(id) || (decision !== 'confirm' && decision !== 'reject')) return invalid;
  return callApi(`/ai/actions/${id}/${decision}`, post());
}
