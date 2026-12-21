// Lavin RBAC applied to Corteza (ADR-001 §3): the caller's grants become a Corteza query filter
// (pushed down) and the same rules are checked again on every returned record (defense in depth).
// Only UUIDs ever enter the query text.
import { grantsOf, type Access, type Grant, type Restriction } from '@lavin/authz';
import type { CrmRecord } from './mapping.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function literal(value: string): string {
  if (!UUID.test(value)) throw new Error('scope value is not a UUID');
  return `'${value}'`;
}

function restrictionQuery(restriction: Restriction, access: Access): string | null {
  if (restriction.scope === 'team' || restriction.scope === 'business_unit') {
    const column = restriction.scope === 'team' ? 'team_id' : 'bu_id';
    if (!restriction.ids.length) return null;
    return '(' + restriction.ids.map((id) => `${column} = ${literal(id)}`).join(' OR ') + ')';
  }
  // PoC: Corteza records carry one owner, used for both "own" and "assigned".
  return access.userId ? `owner_user_id = ${literal(access.userId)}` : null;
}

function grantQuery(grant: Grant, access: Access): string | null {
  const parts = grant.map((restriction) => restrictionQuery(restriction, access));
  return parts.some((part) => part === null) ? null : parts.join(' AND ');
}

/** Corteza filter for one permission; null = no usable grant (deny). */
export function scopeQuery(access: Access, permission: string): string | null {
  const grants = grantsOf(access, permission) ?? [];
  const tenant = `tenant_id = ${literal(access.tenantId)}`;
  if (grants.some((grant) => grant.length === 0)) return tenant;
  const clauses = grants
    .map((grant) => grantQuery(grant, access))
    .filter((query) => query !== null);
  return clauses.length ? `${tenant} AND ((${clauses.join(') OR (')}))` : null;
}

/** What a scope check reads of a record: where it sits and who owns it. */
export type RecordSeat = Pick<CrmRecord, 'tenantId' | 'teamId' | 'businessUnitId' | 'ownerUserId'>;

function restrictionAllows(restriction: Restriction, access: Access, record: RecordSeat): boolean {
  if (restriction.scope === 'team')
    return record.teamId !== null && restriction.ids.includes(record.teamId);
  if (restriction.scope === 'business_unit')
    return record.businessUnitId !== null && restriction.ids.includes(record.businessUnitId);
  return access.userId !== null && record.ownerUserId === access.userId;
}

export function inScope(access: Access, permission: string, record: RecordSeat): boolean {
  if (record.tenantId !== access.tenantId) return false;
  return (grantsOf(access, permission) ?? []).some((grant) =>
    grant.every((restriction) => restrictionAllows(restriction, access, record)),
  );
}
