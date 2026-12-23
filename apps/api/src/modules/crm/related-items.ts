// Meetings and tasks about a record, in that record's timeline (T-107, T-579, T-610), each inside the
// reader's own scope: `meeting.room.join` and `tasks.task.view`. The caller has already checked the
// record is visible.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { cursorClause, parameters, type RelatedQuery } from './timeline-cursor.ts';

export interface RelatedItem {
  type: 'meeting' | 'task';
  id: string;
  at: string;
  summary?: string;
  link: string;
}

interface TitledRow {
  id: string;
  at: Date;
  summary: string | null;
}

const titled = (type: RelatedItem['type'], rows: TitledRow[]): RelatedItem[] =>
  rows.map((row) => ({
    type,
    id: row.id,
    at: row.at.toISOString(),
    ...(row.summary ? { summary: row.summary } : {}),
    link: `/${type}s/${row.id}`,
  }));

export async function meetingItems(pool: Pool, access: Access, query: RelatedQuery) {
  const values = [...parameters(query.related.id, query.cursor), query.related.type];
  const scope = scopeFilter(access, 'meeting.room.join', {
    columns: {
      tenant: 'm.tenant_id',
      businessUnit: 'm.business_unit_id',
      team: 'm.team_id',
      assignee: 'm.created_by',
      owner: 'm.created_by',
    },
    firstParameter: values.length + 1,
  });
  const { rows } = await pool.query<TitledRow>(
    `SELECT m.id::text, m.starts_at AS at, m.title AS summary FROM meet.meeting m
      WHERE m.related_id = $1::uuid AND m.related_type = $${values.length}
        ${cursorClause('m.id::text', 'm.starts_at', query.cursor)} AND ${scope.text}
      ORDER BY m.starts_at DESC, m.id DESC LIMIT ${query.limit + 1}`,
    [...values, ...scope.values],
  );
  return titled('meeting', rows);
}

export async function taskItems(pool: Pool, access: Access, query: RelatedQuery) {
  const { type, id, ref } = query.related;
  const values = [...parameters([id, ref], query.cursor), type];
  const scope = scopeFilter(access, 'tasks.task.view', {
    columns: {
      tenant: 't.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 't.team_id',
      assignee: 't.assignee_id',
      owner: 't.owner_id',
    },
    firstParameter: values.length + 1,
  });
  const { rows } = await pool.query<TitledRow>(
    `SELECT t.id::text, t.created_at AS at, t.title AS summary FROM task.task t
      WHERE t.related_id = ANY($1::text[]) AND t.related_type = $${values.length}
        ${cursorClause('t.id::text', 't.created_at', query.cursor)} AND ${scope.text}
      ORDER BY t.created_at DESC, t.id DESC LIMIT ${query.limit + 1}`,
    [...values, ...scope.values],
  );
  return titled('task', rows);
}
