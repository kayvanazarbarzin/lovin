// The deal's own timeline (T-579), newest first with the contact timeline's keyset cursor. Its
// creation, stage moves and edits come from the deal's successful audit rows (stage names from the
// pinned pipeline version, in the reader's language); quote and contract versions only of the
// documents the reader may view (as GET /deals/{id}/documents); meetings and tasks about the deal
// within the reader's meeting and task scopes; calls asked for from the deal page (dialed-calls.ts).
// The caller has already checked the deal is visible.
import { hasPermission, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { labelIn, type LabelLocale, type Pipeline } from '@lavin/settings';
import { pipelinesAt } from './deals.ts';
import { dialedCallItems, type CallOutcome } from './dialed-calls.ts';
import type { CrmOptions } from './options.ts';
import { meetingItems, taskItems } from './related-items.ts';
import { cursorClause, parameters, type TimelineCursor } from './timeline-cursor.ts';

export const DEAL_TIMELINE_TYPES = [
  'created',
  'stage',
  'edited',
  'quote',
  'contract',
  'meeting',
  'task',
  'call',
] as const;
type DealTimelineType = (typeof DEAL_TIMELINE_TYPES)[number];

export interface DealTimelineItem {
  type: DealTimelineType;
  id: string;
  at: string;
  summary?: string;
  from?: string;
  to?: string;
  fields?: string[];
  version?: number;
  state?: string;
  outcome?: CallOutcome;
  duration_seconds?: number;
  link?: string;
}

export interface DealTimelineQuery {
  dealId: string;
  dealRef: string;
  /** The deal's pinned pipeline, for stage names. */
  pipeline: { key: string; version: number };
  locale: LabelLocale;
  cursor?: TimelineCursor;
  limit: number;
}

type Source = (
  options: CrmOptions,
  access: Access,
  input: DealTimelineQuery,
) => Promise<DealTimelineItem[]>;

interface AuditRow {
  id: string;
  at: Date;
  action: string;
  changes: Record<string, unknown> | null;
}

async function pinnedPipeline(options: CrmOptions, access: Access, input: DealTimelineQuery) {
  const pinned = await pipelinesAt(options.pool, access.tenantId, input.pipeline.version);
  return pinned?.pipelines.find((item) => item.key === input.pipeline.key) ?? null;
}

function auditItem(
  row: AuditRow,
  pipeline: Pipeline | null,
  locale: LabelLocale,
): DealTimelineItem {
  const stage = (id: unknown) => {
    const found = pipeline?.stages.find((item) => item.id === id);
    return found ? labelIn(found.name, locale) : String(id ?? '');
  };
  const base = { id: row.id, at: row.at.toISOString() };
  const changes = row.changes ?? {};
  if (row.action === 'crm.deal.transition') {
    const [from, to] = [stage(changes['from_stage']), stage(changes['to_stage'])];
    return { ...base, type: 'stage', from, to };
  }
  if (row.action === 'crm.deal.edit') {
    const fields = Array.isArray(changes['fields']) ? changes['fields'].map(String) : [];
    return { ...base, type: 'edited', fields };
  }
  const named = pipeline ? { summary: labelIn(pipeline.name, locale) } : {};
  return { ...base, type: 'created', ...named };
}

const auditItems: Source = async (options, access, input) => {
  const tenant = input.cursor ? 4 : 2;
  const [pipeline, { rows }] = await Promise.all([
    pinnedPipeline(options, access, input),
    options.pool.query<AuditRow>(
      `SELECT a.id::text, a.occurred_at AS at, a.action, a.changes FROM logs.audit_event a
        WHERE a.entity_id = $1 ${cursorClause('a.id::text', 'a.occurred_at', input.cursor)}
          AND a.tenant_id = $${tenant} AND a.entity_type = 'deal' AND a.outcome = 'success'
          AND a.action IN ('crm.deal.create', 'crm.deal.transition', 'crm.deal.edit')
        ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${input.limit + 1}`,
      [...parameters(input.dealId, input.cursor), access.tenantId],
    ),
  ]);
  return rows.map((row) => auditItem(row, pipeline, input.locale));
};

/** Ids of the deal's quotes and contracts the reader may view (Corteza scope per kind). */
async function visibleDocuments(options: CrmOptions, access: Access, dealId: string) {
  const ids: string[] = [];
  for (const kind of ['quote', 'contract'] as const) {
    if (!hasPermission(access, `crm.${kind}.view`)) continue;
    const page = await options.crm.list(access, kind, { filters: { deal_id: dealId }, limit: 100 });
    ids.push(...page.items.map((record) => recordAggregateId(access.tenantId, kind, record.id)));
  }
  return ids;
}

interface VersionRow {
  id: string;
  document_id: string;
  at: Date;
  kind: 'quote' | 'contract';
  title: string;
  version: number;
  state: string;
}

const documentItems: Source = async (options, access, input) => {
  const ids = await visibleDocuments(options, access, input.dealId);
  if (ids.length === 0) return [];
  const id = "(v.document_id::text || ':' || v.version)";
  const tenant = input.cursor ? 4 : 2;
  const { rows } = await options.pool.query<VersionRow>(
    `SELECT ${id} AS id, v.document_id::text, v.created_at AS at, v.kind, v.title, v.version,
            v.state
       FROM sale.document_version v
      WHERE v.document_id = ANY($1::uuid[]) ${cursorClause(id, 'v.created_at', input.cursor)}
        AND v.tenant_id = $${tenant}
      ORDER BY v.created_at DESC, ${id} DESC LIMIT ${input.limit + 1}`,
    [...parameters(ids, input.cursor), access.tenantId],
  );
  return rows.map((row) => ({
    type: row.kind,
    id: row.id,
    at: row.at.toISOString(),
    summary: row.title,
    version: row.version,
    state: row.state,
    link: `/sales/documents/${row.document_id}`,
  }));
};

export async function dealTimeline(options: CrmOptions, access: Access, input: DealTimelineQuery) {
  const { dealId, dealRef, cursor, limit } = input;
  const about = {
    related: { type: 'deal' as const, id: dealId, ref: dealRef },
    limit,
    ...(cursor ? { cursor } : {}),
  };
  const pages: DealTimelineItem[][] = await Promise.all([
    auditItems(options, access, input),
    documentItems(options, access, input),
    ...[meetingItems, taskItems, dialedCallItems].map((load) => load(options.pool, access, about)),
  ]);
  const all = pages.flat().sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  return { items: all.slice(0, input.limit), hasMore: all.length > input.limit };
}
