// Callers supply field names from their domain schema. Keep free text and unknown values private.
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
]);
const IDENTIFIER = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// Admin-defined codes such as pipeline keys and stage ids (lowercase ASCII, cannot hold a name,
// phone or email).
const CODE = /^[a-z][a-z0-9_-]{0,39}$/;
// `tool`/`tool_refusal`: agent tool names and refusal codes (T-308).
const CODE_FIELDS = new Set(['from_stage', 'to_stage', 'pipeline_key', 'tool', 'tool_refusal']);
const INTEGER_FIELDS = new Set(['version', 'pipeline_version', 'result_status']);

export function redactChanges(changes: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(changes).map(([field, value]) => [field, safeValue(field, value)]),
  );
}

function safeValue(field: string, value: unknown): unknown {
  if (value === null) return null;
  if (
    (field === 'before' || field === 'after') &&
    typeof value === 'object' &&
    !Array.isArray(value)
  ) {
    return redactChanges(value as Record<string, unknown>);
  }
  if (INTEGER_FIELDS.has(field) && Number.isSafeInteger(value)) return value;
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
    if (field === 'status' && STATUSES.has(value)) return value;
    if (IDENTIFIER_FIELDS.has(field) && IDENTIFIER.test(value)) return value;
  }
  return '[REDACTED]';
}
