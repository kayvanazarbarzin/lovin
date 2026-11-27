// Field filter (ADR-003 §Authorization 5): applied to each record before it is serialized.
// Policies come from `auth.field_policy`; a principal without the policy's required permission
// gets the field hidden (removed) or masked. Response schemas must make such fields optional.
import type { Access } from './access.ts';

/** Returns a copy of `record` with this principal's field policies for `entity` applied. */
export function applyFieldPolicy(
  access: Access,
  entity: string,
  record: Record<string, unknown>,
): Record<string, unknown> {
  const rules = Object.hasOwn(access.redactions, entity) ? access.redactions[entity] : undefined;
  if (!rules) return record;
  const result: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(record)) {
    const mode = Object.hasOwn(rules, field) ? rules[field] : undefined;
    if (mode === 'hide') continue;
    result[field] = mode === 'mask' ? mask(value) : value;
  }
  return result;
}

/** Keeps the last 4 characters of values with 8 or more (e.g. phone numbers); objects become null. */
function mask(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const characters = [...String(value)];
  const visible = characters.length >= 8 ? 4 : 0;
  const hidden = characters.length - visible;
  return '*'.repeat(hidden) + characters.slice(hidden).join('');
}
