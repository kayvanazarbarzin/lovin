// Shapes of the inbox API (T-209) as the UI uses them, and the pure state rules of the inbox
// screen: a live update replaces the older copy of a conversation (never a newer one) and the list
// stays newest-activity first, as the API orders it.

export type HandledBy = 'ai' | 'human' | 'closed';

export interface Conversation {
  id: string;
  account_id: string;
  provider: string;
  contact_id: string | null;
  assignee_id: string | null;
  team_id: string | null;
  handled_by: HandledBy;
  tags: string[];
  sla_due_at: string | null;
  sla_breached_at: string | null;
  last_message_at: string | null;
  opened_at: string | null;
  /** Set when the AI handed the conversation to a human (T-309). */
  ai_stopped_at: string | null;
  merged_into_id: string | null;
  version: number;
}

export interface ThreadMessage {
  id: string;
  conversation_id: string;
  direction: 'in' | 'out' | 'note';
  author_type: 'contact' | 'agent' | 'ai' | 'system';
  author_id: string | null;
  subject: string | null;
  body: string | null;
  attachments: unknown[];
  created_at: string;
  delivery: string | null;
}

export interface CannedReply {
  key: string;
  title: string;
  text: string;
}

/** One SSE event of `/inbox/stream`. */
export interface InboxEvent {
  change: string | null;
  message_id: string | null;
  conversation: Conversation;
}

export const PROVIDERS = [
  'bale',
  'telegram',
  'rubika',
  'email',
  'webchat',
  'plugin',
  'kavenegar',
  'sms_http',
] as const;
export const ASSIGNEE_FILTERS = ['me', 'none'] as const;
export const HANDLED_BY: readonly HandledBy[] = ['human', 'ai', 'closed'];

export interface InboxFilters {
  assignee?: (typeof ASSIGNEE_FILTERS)[number];
  handled_by?: HandledBy;
  provider?: (typeof PROVIDERS)[number];
  breached?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function pick<T extends string>(allowed: readonly T[], value: unknown): T | undefined {
  return allowed.find((item) => item === value);
}

/** Filters from the page's search params; anything unknown is dropped. */
export function readFilters(params: Record<string, string | string[] | undefined>): InboxFilters {
  const one = (name: string) => {
    const value = params[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const assignee = pick(ASSIGNEE_FILTERS, one('assignee'));
  const handledBy = pick(HANDLED_BY, one('handled_by'));
  const provider = pick(PROVIDERS, one('provider'));
  return {
    ...(assignee ? { assignee } : {}),
    ...(handledBy ? { handled_by: handledBy } : {}),
    ...(provider ? { provider } : {}),
    ...(one('breached') === 'true' ? { breached: true } : {}),
  };
}

/** Query string of the API list call (and of the page's links). */
export function filterQuery(filters: InboxFilters): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters))
    if (value !== undefined) query.set(name, String(value));
  return query.toString();
}

/** Whether a conversation still belongs to the filtered list. */
export function matchesFilters(conversation: Conversation, filters: InboxFilters, meId?: string) {
  if (conversation.merged_into_id) return false;
  if (filters.handled_by && conversation.handled_by !== filters.handled_by) return false;
  if (filters.provider && conversation.provider !== filters.provider) return false;
  if (filters.breached && !conversation.sla_breached_at) return false;
  if (filters.assignee === 'none' && conversation.assignee_id) return false;
  if (filters.assignee === 'me' && conversation.assignee_id !== (meId ?? null)) return false;
  return true;
}

const activity = (conversation: Conversation) =>
  conversation.last_message_at ? Date.parse(conversation.last_message_at) : 0;

/** Newest activity first; ties by id descending (the API's order). */
export function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort(
    (a, b) => activity(b) - activity(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

/** The list after a live update: newer versions replace, stale ones are ignored. */
export function upsertConversation(
  list: Conversation[],
  update: Conversation,
  keep: (conversation: Conversation) => boolean,
): Conversation[] {
  const current = list.find((item) => item.id === update.id);
  if (current && current.version > update.version) return list;
  const others = list.filter((item) => item.id !== update.id);
  return sortConversations(keep(update) ? [...others, update] : others);
}
