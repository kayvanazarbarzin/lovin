// Knowledge chat state (T-310): the turns on the page, the history the API gets with the next
// question (its limits: 20 turns, 8 000 characters each) and how a stream event changes the answer.
import type { SseEvent } from './sse.ts';

export interface Citation {
  chunk_id: string;
  document_id: string;
  doc_version: number;
  title: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  /** Assistant turns: still streaming. */
  pending?: boolean;
  /** Problem code when the answer failed. */
  failed?: string;
}

const MAX_TURNS = 20;
const MAX_TURN_LENGTH = 8_000;

/** Earlier turns for the API, oldest first: finished, non-empty, not failed. */
export function historyOf(turns: ChatTurn[]): { role: ChatTurn['role']; content: string }[] {
  return turns
    .filter((turn) => !turn.pending && !turn.failed && turn.content.trim())
    .slice(-MAX_TURNS)
    .map((turn) => ({ role: turn.role, content: turn.content.slice(0, MAX_TURN_LENGTH) }));
}

/** One link per cited document version, in the order first cited. */
export function uniqueSources(citations: Citation[]): Citation[] {
  const seen = new Set<string>();
  return citations.filter((citation) => {
    const key = `${citation.document_id}@${citation.doc_version}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parsed(data: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The assistant turn after one `/ai/reply/stream` event. */
export function applyEvent(turn: ChatTurn, event: SseEvent): ChatTurn {
  const data = parsed(event.data);
  if (event.event === 'delta')
    return {
      ...turn,
      content: turn.content + (typeof data['text'] === 'string' ? data['text'] : ''),
    };
  if (event.event === 'done') {
    const citations = Array.isArray(data['citations']) ? (data['citations'] as Citation[]) : [];
    return { ...turn, citations, pending: false };
  }
  if (event.event === 'error')
    return { ...turn, pending: false, failed: String(data['code'] ?? 'ERROR') };
  return turn;
}
