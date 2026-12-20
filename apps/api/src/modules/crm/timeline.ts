import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { DEAL_SCOPE_COLUMNS, DEAL_TEAM_JOIN } from './deal-board.ts';

export const TIMELINE_TYPES = [
  'message',
  'call',
  'deal',
  'task',
  'case',
  'contract',
  'consent',
  'activity',
  'content',
  'meeting',
] as const;
export type TimelineType = (typeof TIMELINE_TYPES)[number];

export interface TimelineItem {
  type: TimelineType;
  id: string;
  at: string;
  summary?: string;
  link: string;
}

interface Row {
  id: string;
  at: Date;
  summary: string | null;
}

interface TimelineQuery {
  contactId: string;
  contactRef: string;
  cursor?: { at: string; id: string };
  limit: number;
  types?: TimelineType[];
}

/** The keyset condition after `cursor` (its instant and id at `$2`, `$3`); empty on the first page. */
export const cursorClause = (
  id: string,
  at: string,
  cursor: { at: string; id: string } | undefined,
) => (cursor ? `AND (${at}, ${id}) < ($2::timestamptz, $3)` : '');

export const parameters = (contact: unknown, cursor: { at: string; id: string } | undefined) =>
  cursor ? [contact, cursor.at, cursor.id] : [contact];

async function callItems(pool: Pool, access: Access, input: TimelineQuery) {
  const first = input.cursor ? 4 : 2;
  const scope = scopeFilter(access, 'cti.call.view', {
    columns: {
      tenant: 'c.tenant_id',
      team: 'tm.team_id',
      assignee: 'c.agent_user_id',
      owner: 'c.agent_user_id',
    },
    firstParameter: first,
  });
  const { rows } = await pool.query<Row>(
    `SELECT DISTINCT c.id::text, c.started_at AS at, COALESCE(c.disposition, c.direction) AS summary
       FROM call.call c JOIN cust.identity i ON i.id = c.identity_id
       LEFT JOIN orgs.team_member tm ON tm.user_id = c.agent_user_id
      WHERE i.crm_contact_id = $1 ${cursorClause('c.id::text', 'c.started_at', input.cursor)}
        AND ${scope.text} ORDER BY c.started_at DESC, c.id::text DESC LIMIT ${input.limit + 1}`,
    [...parameters(input.contactRef, input.cursor), ...scope.values],
  );
  return items('call', rows, '/cti/calls');
}

async function caseItems(pool: Pool, access: Access, input: TimelineQuery) {
  const first = input.cursor ? 4 : 2;
  const scope = scopeFilter(access, 'support.case.view', {
    columns: {
      tenant: 't.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 't.team_id',
      assignee: 't.assignee_id',
      owner: 't.assignee_id',
    },
    firstParameter: first,
  });
  const { rows } = await pool.query<Row>(
    `SELECT t.id::text, t.created_at AS at, t.title AS summary FROM care.ticket t
      WHERE t.crm_contact_id = $1 ${cursorClause('t.id::text', 't.created_at', input.cursor)}
        AND ${scope.text} ORDER BY t.created_at DESC, t.id DESC LIMIT ${input.limit + 1}`,
    [...parameters(input.contactRef, input.cursor), ...scope.values],
  );
  return items('case', rows, '/cases');
}

async function messageItems(pool: Pool, access: Access, input: TimelineQuery) {
  const first = input.cursor ? 4 : 2;
  const scope = scopeFilter(access, 'channels.message.view', {
    columns: {
      tenant: 'm.tenant_id',
      team: 'v.team_id',
      assignee: 'v.assignee_id',
      owner: 'v.assignee_id',
    },
    firstParameter: first,
  });
  const { rows } = await pool.query<Row>(
    `SELECT m.id::text, m.created_at AS at, m.direction AS summary FROM chnl.message m
       JOIN chnl.conversation v ON v.id = m.conversation_id
       JOIN cust.identity i ON i.id = v.identity_id
      WHERE i.crm_contact_id = $1 ${cursorClause('m.id::text', 'm.created_at', input.cursor)}
        AND ${scope.text} ORDER BY m.created_at DESC, m.id DESC LIMIT ${input.limit + 1}`,
    [...parameters(input.contactRef, input.cursor), ...scope.values],
  );
  return items('message', rows, '/channels/messages');
}

async function dealItems(pool: Pool, access: Access, input: TimelineQuery) {
  const first = input.cursor ? 4 : 2;
  const scope = scopeFilter(access, 'crm.deal.view', {
    columns: DEAL_SCOPE_COLUMNS,
    firstParameter: first,
  });
  const { rows } = await pool.query<Row>(
    `SELECT d.record_id AS id, d.changed_at AS at, d.fields->>'title' AS summary
       FROM sale.crm_record d ${DEAL_TEAM_JOIN} WHERE d.entity = 'deal' AND NOT d.deleted
        AND d.fields->>'contact_id' = $1 ${cursorClause('d.record_id', 'd.changed_at', input.cursor)}
        AND ${scope.text} ORDER BY d.changed_at DESC, d.record_id DESC LIMIT ${input.limit + 1}`,
    [...parameters(input.contactRef, input.cursor), ...scope.values],
  );
  return items('deal', rows, '/deals');
}

async function taskItems(pool: Pool, access: Access, input: TimelineQuery) {
  const first = input.cursor ? 4 : 2;
  const scope = scopeFilter(access, 'tasks.task.view', {
    columns: {
      tenant: 't.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 't.team_id',
      assignee: 't.assignee_id',
      owner: 't.owner_id',
    },
    firstParameter: first,
  });
  const { rows } = await pool.query<Row>(
    `SELECT t.id::text, t.created_at AS at, t.title AS summary FROM task.task t
      WHERE t.related_type = 'contact' AND t.related_id = ANY($1::text[])
        ${cursorClause('t.id::text', 't.created_at', input.cursor)} AND ${scope.text}
      ORDER BY t.created_at DESC, t.id DESC LIMIT ${input.limit + 1}`,
    [...parameters([input.contactId, input.contactRef], input.cursor), ...scope.values],
  );
  return items('task', rows, '/tasks');
}

async function meetingItems(pool: Pool, access: Access, input: TimelineQuery) {
  const first = input.cursor ? 4 : 2;
  const scope = scopeFilter(access, 'meeting.room.join', {
    columns: {
      tenant: 'm.tenant_id',
      businessUnit: 'm.business_unit_id',
      team: 'm.team_id',
      assignee: 'm.created_by',
      owner: 'm.created_by',
    },
    firstParameter: first,
  });
  const { rows } = await pool.query<Row>(
    `SELECT m.id::text, m.starts_at AS at, m.title AS summary FROM meet.meeting m
      WHERE m.contact_id = $1 ${cursorClause('m.id::text', 'm.starts_at', input.cursor)}
        AND ${scope.text} ORDER BY m.starts_at DESC, m.id DESC LIMIT ${input.limit + 1}`,
    [...parameters(input.contactId, input.cursor), ...scope.values],
  );
  return items('meeting', rows, '/meetings');
}

function items(type: TimelineType, rows: Row[], base: string): TimelineItem[] {
  return rows.map((row) => ({
    type,
    id: row.id,
    at: row.at.toISOString(),
    ...(row.summary ? { summary: row.summary } : {}),
    link: `${base}/${row.id}`,
  }));
}

export async function contactTimeline(pool: Pool, access: Access, input: TimelineQuery) {
  const selected = new Set<TimelineType>(input.types ?? TIMELINE_TYPES);
  const sources = [
    ['message', messageItems],
    ['call', callItems],
    ['deal', dealItems],
    ['task', taskItems],
    ['case', caseItems],
    ['meeting', meetingItems],
  ] as const;
  const pages = await Promise.all(
    sources.filter(([type]) => selected.has(type)).map(([, load]) => load(pool, access, input)),
  );
  const all = pages.flat().sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const page = all.slice(0, input.limit);
  return { items: page, hasMore: all.length > input.limit };
}

export const encodeTimelineCursor = (item: { at: string; id: string }) =>
  Buffer.from(JSON.stringify({ at: item.at, id: item.id })).toString('base64url');

export function decodeTimelineCursor(value?: string) {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    if (typeof parsed['at'] !== 'string' || Number.isNaN(Date.parse(parsed['at']))) return null;
    return typeof parsed['id'] === 'string' ? { at: parsed['at'], id: parsed['id'] } : null;
  } catch {
    return null;
  }
}
