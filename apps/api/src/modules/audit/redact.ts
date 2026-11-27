// Callers supply field names from their domain schema. Keep free text and unknown values private.
import { scoreOverrideReason } from './schema.ts';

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
]);
const IDENTIFIER = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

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
  if (field === 'version' && Number.isSafeInteger(value)) return value;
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
    if (
      ['role_id', 'scope_id', 'team_id', 'business_unit_id'].includes(field) &&
      IDENTIFIER.test(value)
    )
      return value;
  }
  return '[REDACTED]';
}
