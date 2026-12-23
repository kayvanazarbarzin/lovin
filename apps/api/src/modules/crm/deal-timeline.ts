// The deal's own timeline (T-579), newest first with the contact timeline's keyset cursor. Its
// creation, stage moves and edits come from the deal's successful audit rows (stage names from the
// pinned pipeline version, in the reader's language); quote and contract versions only of the
// documents the reader may view (as GET /deals/{id}/documents); meetings and tasks about the deal
// within the reader's meeting and task scopes; calls asked for from the deal page (T-605) within the
// reader's `cti.call.dial` scope over the requester, as status and time, with the outcome for the
// customer and the talk time once the call has ended (T-608; no number: a phone the contact's field
// policy masks stays masked). The caller has already checked the deal is visible.
import { hasPermission, scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { labelIn, type LabelLocale, type Pipeline } from '@lavin/settings';
import { pipelinesAt } from './deals.ts';
import type { CrmOptions } from './options.ts';
import { cursorClause, parameters } from './timeline.ts';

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

/** How a dialed call went: the customer's leg, or `agent_missed` = the agent's phone never answered. */
export const CALL_OUTCOMES = ['answered', 'missed', 'busy', 'failed', 'agent_missed'] as const;
type CallOutcome = (typeof CALL_OUTCOMES)[number];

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
  cursor?: { at: string; id: string };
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

interface TitledRow {
  id: string;
  at: Date;
  summary: string | null;
}

function titled(type: 'meeting' | 'task', rows: TitledRow[], base: string): DealTimelineItem[] {
  return rows.map((row) => ({
    type,
    id: row.id,
    at: row.at.toISOString(),
    ...(row.summary ? { summary: row.summary } : {}),
    link: `${base}/${row.id}`,
  }));
}

const meetingItems: Source = async (options, access, input) => {
  const scope = scopeFilter(access, 'meeting.room.join', {
    columns: {
      tenant: 'm.tenant_id',
      businessUnit: 'm.business_unit_id',
      team: 'm.team_id',
      assignee: 'm.created_by',
      owner: 'm.created_by',
    },
    firstParameter: input.cursor ? 4 : 2,
  });
  const { rows } = await options.pool.query<TitledRow>(
    `SELECT m.id::text, m.starts_at AS at, m.title AS summary FROM meet.meeting m
      WHERE m.related_type = 'deal' AND m.related_id = $1::uuid
        ${cursorClause('m.id::text', 'm.starts_at', input.cursor)} AND ${scope.text}
      ORDER BY m.starts_at DESC, m.id DESC LIMIT ${input.limit + 1}`,
    [...parameters(input.dealId, input.cursor), ...scope.values],
  );
  return titled('meeting', rows, '/meetings');
};

const taskItems: Source = async (options, access, input) => {
  const scope = scopeFilter(access, 'tasks.task.view', {
    columns: {
      tenant: 't.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 't.team_id',
      assignee: 't.assignee_id',
      owner: 't.owner_id',
    },
    firstParameter: input.cursor ? 4 : 2,
  });
  const { rows } = await options.pool.query<TitledRow>(
    `SELECT t.id::text, t.created_at AS at, t.title AS summary FROM task.task t
      WHERE t.related_type = 'deal' AND t.related_id = ANY($1::text[])
        ${cursorClause('t.id::text', 't.created_at', input.cursor)} AND ${scope.text}
      ORDER BY t.created_at DESC, t.id DESC LIMIT ${input.limit + 1}`,
    [...parameters([input.dealId, input.dealRef], input.cursor), ...scope.values],
  );
  return titled('task', rows, '/tasks');
};

interface CallRow {
  id: string;
  at: Date;
  state: string;
  outcome: CallOutcome | null;
  duration_seconds: number | null;
}

/**
 * The ended call of dial request `d` (its linkedid is the request id, T-606). Not the call's own
 * disposition: that says answered once the agent picks up. The customer's leg is the first answered
 * one that is not the agent's, else the last that rang (a second trunk is one more leg).
 */
const DIALED_CALL = `
  SELECT CASE WHEN c.answered_at IS NULL THEN 'agent_missed' ELSE customer.disposition END AS outcome,
         CASE WHEN customer.disposition = 'answered' AND NOT c.end_estimated
              THEN round(extract(epoch FROM c.ended_at - customer.answered_at))::int
         END AS duration_seconds
    FROM call.call c
    LEFT JOIN LATERAL (
      SELECT l.disposition, l.answered_at FROM call.leg l
       WHERE l.call_id = c.id AND l.ringing_at IS NOT NULL AND l.extension <> d.extension
       ORDER BY l.answered_at NULLS LAST, l.ringing_at DESC LIMIT 1) customer ON true
   WHERE c.tenant_id = d.tenant_id AND c.connection_id = d.connection_id
     AND c.linkedid = d.id::text AND c.ended_at IS NOT NULL`;

const callItems: Source = async (options, access, input) => {
  const scope = scopeFilter(access, 'cti.call.dial', {
    columns: {
      tenant: 'd.tenant_id',
      businessUnit: 'requester.business_unit_id',
      team: 'requester_team.team_id',
      assignee: 'd.requested_by',
      owner: 'd.requested_by',
    },
    firstParameter: input.cursor ? 4 : 2,
  });
  const at = 'COALESCE(d.due_at, d.requested_at)';
  const { rows } = await options.pool.query<CallRow>(
    `SELECT DISTINCT d.id::text, ${at} AS at, d.status AS state, dialed.outcome,
            dialed.duration_seconds
       FROM call.dial_request d LEFT JOIN LATERAL (${DIALED_CALL}) dialed ON true
       LEFT JOIN orgs.user_profile requester ON requester.id = d.requested_by
       LEFT JOIN orgs.team_member requester_team ON requester_team.user_id = d.requested_by
      WHERE d.related_type = 'deal' AND d.related_id = $1
        ${cursorClause('d.id::text', at, input.cursor)} AND ${scope.text}
      ORDER BY ${at} DESC, d.id::text DESC LIMIT ${input.limit + 1}`,
    [...parameters(input.dealId, input.cursor), ...scope.values],
  );
  return rows.map((row) => ({
    type: 'call',
    id: row.id,
    at: row.at.toISOString(),
    state: row.state,
    ...(row.outcome ? { outcome: row.outcome } : {}),
    ...(row.duration_seconds === null ? {} : { duration_seconds: row.duration_seconds }),
  }));
};

export async function dealTimeline(options: CrmOptions, access: Access, input: DealTimelineQuery) {
  const sources = [auditItems, documentItems, meetingItems, taskItems, callItems];
  const pages = await Promise.all(sources.map((load) => load(options, access, input)));
  const all = pages.flat().sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  return { items: all.slice(0, input.limit), hasMore: all.length > input.limit };
}
