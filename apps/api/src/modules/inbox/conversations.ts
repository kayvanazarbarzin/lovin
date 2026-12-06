// Scoped conversation reads of the unified inbox (T-209). Every query is bound by `scopeFilter` of the
// permission the caller uses (view, send, assign) on the conversation's team / assignee / the team's
// business unit; a conversation out of scope is simply absent (404 at the route). Conversations
// merged into another are hidden from the list and refused as targets of actions.
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { ClientBase, Pool } from 'pg';

export const VIEW = 'channels.message.view' as const;
export const SEND = 'channels.message.send' as const;

export interface InboxConversation {
  id: string;
  tenant_id: string;
  account_id: string;
  provider: string;
  external_chat_id: string;
  identity_id: string | null;
  crm_contact_id: string | null;
  assignee_id: string | null;
  team_id: string | null;
  handled_by: 'ai' | 'human' | 'closed';
  tags: string[];
  sla_due_at: Date | null;
  sla_breached_at: Date | null;
  last_message_at: Date | null;
  opened_at: Date | null;
  merged_into_id: string | null;
  ai_stopped_at: Date | null;
  version: number;
}

const SELECT = `SELECT c.id, c.tenant_id, c.account_id, a.provider, c.external_chat_id, c.identity_id,
         i.crm_contact_id, c.assignee_id, c.team_id, c.handled_by, c.tags, c.sla_due_at,
         c.sla_breached_at, c.last_message_at, c.opened_at, c.merged_into_id, c.ai_stopped_at,
         c.version
    FROM chnl.conversation c
    JOIN chnl.account a ON a.id = c.account_id
    LEFT JOIN orgs.team t ON t.id = c.team_id
    LEFT JOIN cust.identity i ON i.id = c.identity_id AND i.unlinked_at IS NULL`;

function scope(access: Access, permission: string, firstParameter: number) {
  return scopeFilter(access, permission, {
    columns: {
      tenant: 'c.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 'c.team_id',
      assignee: 'c.assignee_id',
    },
    firstParameter,
  });
}

/** The conversation if `permission` reaches it; `lock` takes the row lock for an update. */
export async function findConversation(
  db: ClientBase | Pool,
  input: { access: Access; permission: string; id: string; lock?: boolean },
) {
  const filter = scope(input.access, input.permission, 2);
  const { rows } = await db.query<InboxConversation>(
    `${SELECT} WHERE c.id = $1 AND ${filter.text} ${input.lock ? 'FOR UPDATE OF c' : ''}`,
    [input.id, ...filter.values],
  );
  return rows[0];
}

/** Unscoped read by id, for internal use after a scoped check (never answers a caller directly). */
export async function loadConversation(db: ClientBase | Pool, id: string) {
  const { rows } = await db.query<InboxConversation>(`${SELECT} WHERE c.id = $1`, [id]);
  return rows[0];
}

export interface ConversationFilters {
  handled_by?: 'ai' | 'human' | 'closed' | undefined;
  assignee?: 'me' | 'none' | string | undefined;
  team_id?: string | undefined;
  tag?: string | undefined;
  provider?: string | undefined;
  breached?: boolean | undefined;
  /** Opaque cursor from the previous page. */
  cursor?: string | undefined;
  limit: number;
}

type Condition = (parameter: (value: unknown) => string) => string;

function assigneeCondition(access: Access, assignee: string): Condition {
  if (assignee === 'none') return () => 'c.assignee_id IS NULL';
  const id = assignee === 'me' ? access.userId : assignee;
  return (parameter) => `c.assignee_id = ${parameter(id)}`;
}

function conditions(access: Access, filters: ConversationFilters): Condition[] {
  const list: Condition[] = [() => 'c.merged_into_id IS NULL'];
  if (filters.handled_by) list.push((p) => `c.handled_by = ${p(filters.handled_by)}`);
  if (filters.assignee) list.push(assigneeCondition(access, filters.assignee));
  if (filters.team_id) list.push((p) => `c.team_id = ${p(filters.team_id)}`);
  if (filters.tag) list.push((p) => `${p(filters.tag)} = ANY(c.tags)`);
  if (filters.provider) list.push((p) => `a.provider = ${p(filters.provider)}`);
  if (filters.breached !== undefined)
    list.push(() => `c.sla_breached_at IS ${filters.breached ? 'NOT ' : ''}NULL`);
  const cursor = decodeCursor(filters.cursor);
  if (cursor)
    list.push(
      (p) =>
        `(coalesce(c.last_message_at, 'epoch'), c.id) < (${p(cursor.at)}::timestamptz, ${p(cursor.id)}::uuid)`,
    );
  return list;
}

function decodeCursor(cursor: string | undefined) {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  return at && id && /^[0-9a-f-]{36}$/.test(id) && !Number.isNaN(Date.parse(at))
    ? { at, id }
    : null;
}

function encodeCursor(row: InboxConversation) {
  const at = (row.last_message_at ?? new Date(0)).toISOString();
  return Buffer.from(`${at}|${row.id}`, 'utf8').toString('base64url');
}

/** Newest activity first; `next_cursor` when there may be more. */
export async function listConversations(
  pool: Pool,
  input: { access: Access; filters: ConversationFilters },
) {
  const filter = scope(input.access, VIEW, 1);
  const values: unknown[] = [...filter.values];
  const parameter = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const where = [filter.text, ...conditions(input.access, input.filters).map((c) => c(parameter))];
  const limit = parameter(input.filters.limit + 1);
  const { rows } = await pool.query<InboxConversation>(
    `${SELECT} WHERE ${where.join(' AND ')}
      ORDER BY coalesce(c.last_message_at, 'epoch') DESC, c.id DESC LIMIT ${limit}`,
    values,
  );
  const page = rows.slice(0, input.filters.limit);
  const last = page.at(-1);
  return {
    items: page,
    next_cursor: rows.length > input.filters.limit && last ? encodeCursor(last) : null,
  };
}

/** API view of a conversation (contact id as the Lavin CRM aggregate id). */
export function toConversation(row: InboxConversation) {
  return {
    id: row.id,
    account_id: row.account_id,
    provider: row.provider,
    contact_id: row.crm_contact_id
      ? recordAggregateId(row.tenant_id, 'contact', row.crm_contact_id)
      : null,
    assignee_id: row.assignee_id,
    team_id: row.team_id,
    handled_by: row.handled_by,
    tags: row.tags,
    sla_due_at: row.sla_due_at?.toISOString() ?? null,
    sla_breached_at: row.sla_breached_at?.toISOString() ?? null,
    last_message_at: row.last_message_at?.toISOString() ?? null,
    opened_at: row.opened_at?.toISOString() ?? null,
    ai_stopped_at: row.ai_stopped_at?.toISOString() ?? null,
    merged_into_id: row.merged_into_id,
    version: row.version,
  };
}
