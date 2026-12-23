// The lead's own timeline (T-610), newest first with the shared keyset cursor: its creation and edits
// from the lead's successful audit rows (names of the changed fields only), meetings and tasks about
// it, and the calls asked for from its page, each inside the reader's own scope. Merges have their
// own list (lead-merges.ts). The caller has already checked the lead is visible.
import type { Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { dialedCallItems, type CallOutcome } from './dialed-calls.ts';
import { meetingItems, taskItems } from './related-items.ts';
import { cursorClause, parameters, type RelatedQuery } from './timeline-cursor.ts';

export const LEAD_TIMELINE_TYPES = ['created', 'edited', 'meeting', 'task', 'call'] as const;

export interface LeadTimelineItem {
  type: (typeof LEAD_TIMELINE_TYPES)[number];
  id: string;
  at: string;
  summary?: string;
  fields?: string[];
  state?: string;
  outcome?: CallOutcome;
  duration_seconds?: number;
  link?: string;
}

interface AuditRow {
  id: string;
  at: Date;
  action: string;
  changes: { fields?: unknown } | null;
}

async function auditItems(
  pool: Pool,
  access: Access,
  query: RelatedQuery,
): Promise<LeadTimelineItem[]> {
  const values = [...parameters(query.related.id, query.cursor), access.tenantId];
  const { rows } = await pool.query<AuditRow>(
    `SELECT a.id::text, a.occurred_at AS at, a.action, a.changes FROM logs.audit_event a
      WHERE a.entity_id = $1 ${cursorClause('a.id::text', 'a.occurred_at', query.cursor)}
        AND a.tenant_id = $${values.length} AND a.entity_type = 'lead' AND a.outcome = 'success'
        AND a.action IN ('crm.lead.create', 'crm.lead.edit')
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${query.limit + 1}`,
    values,
  );
  return rows.map((row) => {
    const base = { id: row.id, at: row.at.toISOString() };
    if (row.action === 'crm.lead.create') return { ...base, type: 'created' };
    const fields = row.changes?.fields;
    return { ...base, type: 'edited', fields: Array.isArray(fields) ? fields.map(String) : [] };
  });
}

export async function leadTimeline(pool: Pool, access: Access, query: RelatedQuery) {
  const sources = [auditItems, meetingItems, taskItems, dialedCallItems];
  const pages: LeadTimelineItem[][] = await Promise.all(
    sources.map((load) => load(pool, access, query)),
  );
  const all = pages.flat().sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  return { items: all.slice(0, query.limit), hasMore: all.length > query.limit };
}
