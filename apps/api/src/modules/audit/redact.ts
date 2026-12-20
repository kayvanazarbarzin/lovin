// Callers supply field names from their domain schema. Keep free text and unknown values private.
import { isIP } from 'node:net';
import { z } from 'zod';
import { dealTransitionRefusal, scoreOverrideReason } from './schema.ts';

const SCOPES = new Set(['global', 'tenant', 'business_unit', 'team', 'assigned', 'own']);
const STATUSES = new Set([
  'active',
  'disabled',
  'suspended',
  'pending',
  'approved',
  'rejected',
  'applied',
  'expired',
  'draft',
  'testing',
  'pending_approval',
  'superseded',
  'failed',
  'rolled_back',
  'validated',
  'deployed',
  'retired',
  // case lifecycle (care.ticket)
  'new',
  'assigned',
  'investigating',
  'awaiting_supervisor',
  'responded',
  'closed',
  'reopened',
  // agent tool actions (aiml.tool_action)
  'executing',
  'done',
  // EVAL runs (eval.run, T-405)
  'queued',
  'running',
  'paused',
  'cancelled',
  'budget_exceeded',
  'completed',
  // ERP writes (sale.erp_write, T-553): pending → approved → sending → sent | failed
  'sending',
  'sent',
  // AI change releases (aiml.prompt_release, T-407)
  'evaluating',
  'awaiting_approval',
  'staged',
  'released',
]);
const IDENTIFIER_FIELDS = new Set([
  'role_id',
  'scope_id',
  'team_id',
  'business_unit_id',
  'assignee_id',
  'consent_id',
  'recording_id',
  'identity_id',
  'suggestion_id',
  // role change requests awaiting a second approver (T-346); one a plugin disable expired (T-545)
  'request_id',
  'expired_request_id',
  // organization structure (T-348)
  'user_id',
  'parent_id',
  // EVAL gate (T-406): the run a baseline or a prompt activation rests on
  'run_id',
  'eval_run_id',
  // a case a person opened from a call analysis (T-523)
  'case_id',
  // AI change releases (T-407)
  'release_id',
  'candidate_id',
  // EVAL human labels (T-409): the labelled item, and the run a rubric version was calibrated on
  'run_item_id',
  'calibration_run_id',
  // call transcription (T-522): the AI trace holding the model version and audio length
  'trace_id',
  // ERP writes (T-553): the deal a request sends
  'deal_id',
]);
const IDENTIFIER = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// Admin-defined codes such as pipeline keys and stage ids (lowercase ASCII, cannot hold a name,
// phone or email).
const CODE = /^[a-z][a-z0-9_-]{0,39}$/;
// `tool`/`tool_refusal`: agent tool names and refusal codes (T-308).
// `password_method`: how a local account's password was set (T-347), never the password.
const CODE_FIELDS = new Set([
  'from_stage',
  'to_stage',
  'pipeline_key',
  'tool',
  'tool_refusal',
  'password_method',
  // how a golden-set version was entered (T-402): manual | json | csv
  'import_format',
  // what a person chose for a call analysis' complaint suggestion (T-523): open_case | dismiss
  'decision',
  // EVAL run target adapter (T-405): fixture | local_chat | channel_stub | call_analysis (T-523)
  'adapter',
  // AI release monitoring (T-407): which rate breached (flag_rate | refusal_rate)
  'breach',
  // EVAL human labels (T-409): the judge labelled and the person's verdict (pass | fail)
  'judge',
  'verdict',
  // supervisor monitor (T-521): listen | whisper | barge
  'mode',
  // ERP calls (T-509): login | customer | product | invoice, and a failure code (http_500 …)
  'step',
  'failure',
  // break-glass sign-ins (T-563): Keycloak's event type, client and error codes
  'event_type',
  'client_id',
  'keycloak_error',
]);
// AD group names, paths and DNs of group mappings (T-347): ASCII, no address or Persian name.
const GROUP_REF = /^[A-Za-z0-9 ._,=/-]{1,512}$/;
const INTEGER_FIELDS = new Set([
  'version',
  'pipeline_version',
  'result_status',
  'case_count',
  // EVAL run retry (T-405): failed items queued again
  'retried_items',
  // AI release (T-407): served share %, monitored answers and how many were flagged or refused
  'share',
  'answers',
  'flagged',
  'refused',
  // EVAL human label (T-409): the person's 1–5 score
  'score',
  // call transcripts (T-522): how many segments and redacted spans, never the text
  'segments',
  'redactions',
  // call analysis (T-523): which transcript version the labels were read from
  'transcript_version',
  // ERP sync (T-509): page read, items in it, records written and marked deleted
  'page',
  'items',
  'records_changed',
  'records_deleted',
  // break-glass sign-ins (T-563): Keycloak's event time (epoch ms)
  'event_time',
]);
// `transcript_deleted` (T-522): whether recording retention removed a call transcript too.
// `complaint` (T-523): whether the model read a call as a complaint (a label, not the text).
const BOOLEAN_FIELDS = new Set(['is_lead', 'official_holidays', 'transcript_deleted', 'complaint']);
// Work calendars (T-348): week days, wall times, holiday dates and the IANA zone hold no personal
// data, so each calendar version stays readable in the audit trail.
const WALL_TIME = /^\d{2}:\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ZONE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/;

function calendarValue(field: string, value: unknown): unknown {
  const list = Array.isArray(value) ? (value as unknown[]) : null;
  if (field === 'work_week' && list?.every((day) => Number.isInteger(day))) return value;
  if (field === 'holidays' && list?.every((day) => typeof day === 'string' && DAY.test(day)))
    return value;
  if (typeof value !== 'string') return undefined;
  if ((field === 'day_start' || field === 'day_end') && WALL_TIME.test(value)) return value;
  if (field === 'time_zone' && ZONE.test(value)) return value;
  return undefined;
}
// Analytics exports (T-331): report name, row count, the filter used and the failure code.
const EXPORT_REPORT = /^[a-z_]{1,20}$/;
const EXPORT_ERROR = /^EXPORT_[A-Z_]{1,30}$/;
const CHANNEL = /^[a-z0-9_.-]{1,100}$/;
const exportFilter = z
  .object({
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    channel: z.string().nullable(),
    campaign_id: z.guid().nullable(),
    team_id: z.guid().nullable(),
    status: z.string().regex(CODE).nullable(),
    outcome: z.enum(['open', 'won', 'lost']).nullable(),
    owner_id: z.guid().nullable(),
    // T-504: the forecast period and owner type of a forecast export (codes and numbers only).
    forecast: z
      .object({
        kind: z.enum(['month', 'quarter']),
        year: z.int(),
        number: z.int(),
        by: z.enum(['user', 'team', 'territory', 'group']),
      })
      .strict()
      .nullable()
      .optional(),
    // T-507: the territory of a cohort export.
    territory_id: z.guid().nullable().optional(),
  })
  .strict();

/** A value of an export audit row, or undefined when the field is not one of them. */
function exportValue(field: string, value: unknown): unknown {
  if (field === 'row_count' && Number.isSafeInteger(value)) return value;
  if (field === 'truncated' && typeof value === 'boolean') return value;
  if (field === 'report' && typeof value === 'string' && EXPORT_REPORT.test(value)) return value;
  if (field === 'error' && typeof value === 'string' && EXPORT_ERROR.test(value)) return value;
  if (field !== 'filter') return undefined;
  const filter = exportFilter.safeParse(value);
  if (!filter.success) return undefined;
  // utm_source values are free text: keep only plain codes.
  const channel = filter.data.channel;
  return {
    ...filter.data,
    channel: channel === null || CHANNEL.test(channel) ? channel : '[REDACTED]',
  };
}

/**
 * Which fields an edit changed (T-579): names only, never their values, so a record's timeline can
 * say what was edited. Anything but a short list of code-like names stays redacted.
 */
function fieldNames(field: string, value: unknown): unknown {
  if (field !== 'fields' || !Array.isArray(value) || value.length > 50) return undefined;
  return value.every((name) => typeof name === 'string' && CODE.test(name)) ? value : undefined;
}

export function redactChanges(changes: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(changes).map(([field, value]) => [field, safeValue(field, value)]),
  );
}

function safeValue(field: string, value: unknown): unknown {
  if (value === null) return null;
  const exported = exportValue(field, value) ?? fieldNames(field, value);
  if (exported !== undefined) return exported;
  if (
    (field === 'before' || field === 'after') &&
    typeof value === 'object' &&
    !Array.isArray(value)
  ) {
    return redactChanges(value as Record<string, unknown>);
  }
  if (INTEGER_FIELDS.has(field) && Number.isSafeInteger(value)) return value;
  if (BOOLEAN_FIELDS.has(field) && typeof value === 'boolean') return value;
  // The address a break-glass sign-in came from (T-563): the reviewer needs it.
  if (field === 'sign_in_ip' && typeof value === 'string' && isIP(value) !== 0) return value;
  const calendar = calendarValue(field, value);
  if (calendar !== undefined) return calendar;
  if (CODE_FIELDS.has(field) && typeof value === 'string' && CODE.test(value)) return value;
  if (field === 'refusal' && dealTransitionRefusal.safeParse(value).success) return value;
  if (
    field === 'score_override' &&
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 100
  )
    return value;
  if (field === 'score_override_reason' && scoreOverrideReason.safeParse(value).success)
    return value;
  if (typeof value === 'string') {
    if (field === 'scope_type' && SCOPES.has(value)) return value;
    if (field === 'group_ref' && GROUP_REF.test(value)) return value;
    if (field === 'status' && STATUSES.has(value)) return value;
    if (IDENTIFIER_FIELDS.has(field) && IDENTIFIER.test(value)) return value;
  }
  return '[REDACTED]';
}
