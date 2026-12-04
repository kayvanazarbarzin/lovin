'use server';
// BFF actions of the inbox screen (T-210). The API decides every action (scope, permission,
// version, closed/merged state); these check the shape, forward with the session's token and
// return the API's answer.
import { randomUUID } from 'node:crypto';
import {
  isUuid,
  type Conversation,
  type ThreadMessage,
} from '../../../features/inbox/inbox-model.ts';
import { apiFetch, currentSession } from '../../../lib/session.ts';

const JSON_BODY = { 'content-type': 'application/json' };
/** At most this many pages of 100 messages are shown in one thread. */
const MAX_PAGES = 10;

export type ActionOutcome =
  { ok: true; conversation: Conversation } | { ok: false; status: number; code: string };

async function call(path: string, init: RequestInit = {}) {
  const session = await currentSession();
  if (!session) return { status: 401, body: { code: 'AUTHZ_DENIED' } as Record<string, unknown> };
  const response = await apiFetch(session, `/inbox/conversations/${path}`, init);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, body };
}

async function change(
  id: string,
  input: { method: 'POST' | 'PUT'; path: string; body: unknown; version?: number },
): Promise<ActionOutcome> {
  if (!isUuid(id)) return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const headers: Record<string, string> = { ...JSON_BODY };
  if (input.version !== undefined) headers['if-match'] = `"${input.version}"`;
  const { status, body } = await call(`${id}/${input.path}`, {
    method: input.method,
    headers,
    body: JSON.stringify(input.body),
  });
  if (status >= 200 && status < 300 && body['conversation'])
    return { ok: true, conversation: body['conversation'] as Conversation };
  return { ok: false, status, code: String(body['code'] ?? 'ERROR') };
}

/** The thread of a conversation the caller may view, oldest first; null when out of scope. */
export async function loadThread(id: string): Promise<ThreadMessage[] | null> {
  if (!isUuid(id)) return null;
  const messages: ThreadMessage[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query: string = after ? `?after=${after}` : '';
    const { status, body } = await call(`${id}/messages${query}`);
    if (status !== 200) return null;
    messages.push(...(body['items'] as ThreadMessage[]));
    after = (body['next_after'] as string | null) ?? null;
    if (!after) break;
  }
  return messages;
}

export async function assignConversation(
  id: string,
  input: { assigneeId: string | null; version: number },
): Promise<ActionOutcome> {
  if (input.assigneeId !== null && !isUuid(input.assigneeId))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const body = { assignee_id: input.assigneeId };
  return change(id, { method: 'POST', path: 'assign', body, version: input.version });
}

export async function tagConversation(
  id: string,
  input: { tags: string[]; version: number },
): Promise<ActionOutcome> {
  const tags = input.tags.map((tag) => tag.trim()).filter(Boolean);
  if (tags.length > 20 || tags.some((tag) => tag.length > 50))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return change(id, { method: 'PUT', path: 'tags', body: { tags }, version: input.version });
}

export async function addNote(id: string, text: string): Promise<ActionOutcome> {
  if (!text.trim() || text.length > 10_000)
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return change(id, { method: 'POST', path: 'notes', body: { text } });
}

export async function sendReply(id: string, text: string): Promise<ActionOutcome> {
  if (!text.trim() || text.length > 4096)
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const body = { text, client_msg_id: randomUUID() };
  return change(id, { method: 'POST', path: 'messages', body });
}
