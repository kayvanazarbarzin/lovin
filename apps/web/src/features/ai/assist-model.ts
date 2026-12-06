// Agent assist in the inbox (T-310): API shapes of the chat core and agent tools, the question a
// suggested reply answers (the customer's last message, earlier turns as history) and the list of
// tool actions the agent proposed in this panel (the API has no list; each action is per user).
import type { ThreadMessage } from '../inbox/inbox-model.ts';
import type { Citation } from './chat-model.ts';

export interface RecordResult {
  text: string;
  trace_id: string;
}

export interface ReplyResult {
  answer: string;
  grounded: boolean;
  citations: Citation[];
  trace_id: string;
}

export type ActionStatus = 'pending' | 'executing' | 'done' | 'failed' | 'rejected';

export interface ActionView {
  id: string;
  tool: string;
  status: ActionStatus;
  request: { method: string; path: string; body: Record<string, unknown> };
  trace_id: string | null;
  result_status: number | null;
  result: unknown;
  created_at: string;
  decided_at: string | null;
}

export type AgentResult =
  | { kind: 'reply'; text: string; trace_id: string }
  | { kind: 'refused'; reason: string; tool: string | null; trace_id: string }
  | { kind: 'action'; action: ActionView; trace_id: string };

export interface ReplyRequest {
  question: string;
  history: { role: 'user' | 'assistant'; content: string }[];
}

const MAX_QUESTION = 4_000;
const MAX_TURN = 8_000;
const MAX_HISTORY = 20;

const spoken = (message: ThreadMessage) =>
  message.direction !== 'note' && message.author_type !== 'system' && Boolean(message.body?.trim());

/** The customer's last message as the question; null when the customer has not written yet. */
export function replyRequest(messages: ThreadMessage[]): ReplyRequest | null {
  const turns = messages.filter(spoken);
  const last = turns.findLastIndex((message) => message.author_type === 'contact');
  const question = turns[last]?.body?.trim();
  if (!question) return null;
  const history = turns
    .slice(0, last)
    .slice(-MAX_HISTORY)
    .map((message) => ({
      role: message.author_type === 'contact' ? ('user' as const) : ('assistant' as const),
      content: (message.body ?? '').slice(0, MAX_TURN),
    }));
  return { question: question.slice(0, MAX_QUESTION), history };
}

/** What the action would create, for the confirm list (title, name or reason). */
export function actionSummary(action: ActionView): string {
  const body = action.request.body;
  for (const field of ['title', 'full_name', 'company_name', 'reason'])
    if (typeof body[field] === 'string') return body[field];
  return '';
}

/** A newer copy of an action replaces the older one in place; a new action comes first. */
export function upsertAction(list: ActionView[], action: ActionView): ActionView[] {
  if (!list.some((item) => item.id === action.id)) return [action, ...list];
  return list.map((item) => (item.id === action.id ? action : item));
}
