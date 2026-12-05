// Who may manage which knowledge document. A document carries its own ACL (type + ids), so the
// scope check compares the caller's grant with that ACL: a tenant-wide grant covers every document;
// a business-unit or team grant covers documents whose ACL lies inside the caller's units or teams;
// `own` covers documents the caller uploaded.
import { grantsOf, type Access, type Restriction } from '@lavin/authz';
import type { AclType } from './schema.ts';

export interface Acl {
  type: AclType;
  ids: string[];
}

function restrictionSql(
  restriction: Restriction,
  access: Access,
  parameter: (value: unknown) => string,
) {
  if (!('ids' in restriction)) {
    if (restriction.scope === 'assigned' || !access.userId) return 'FALSE';
    return `created_by = ${parameter(access.userId)}`;
  }
  const type = parameter(restriction.scope);
  return `(acl_scope_type = ${type}::auth.scope_type AND acl_scope_ids <@ ${parameter(restriction.ids)}::uuid[])`;
}

/** SQL fragment for `know.document` rows the caller holds `permission` on (always tenant-bound). */
export function documentFilter(access: Access, permission: string, firstParameter = 1) {
  const values: unknown[] = [];
  const parameter = (value: unknown) => {
    values.push(value);
    return `$${firstParameter + values.length - 1}`;
  };
  const grants = grantsOf(access, permission) ?? [];
  if (grants.length === 0) return { text: 'FALSE', values };
  const tenant = `tenant_id = ${parameter(access.tenantId)}`;
  if (grants.some((grant) => grant.length === 0)) return { text: `(${tenant})`, values };
  const clauses = grants.map(
    (grant) =>
      `(${grant.map((restriction) => restrictionSql(restriction, access, parameter)).join(' AND ')})`,
  );
  return { text: `(${tenant} AND (${clauses.join(' OR ')}))`, values };
}

/** True when the caller may give a new document this ACL. */
export function mayAssign(access: Access, acl: Acl) {
  const grants = grantsOf(access, 'ai.knowledge.ingest') ?? [];
  if (grants.some((grant) => grant.length === 0)) return true;
  if (acl.type === 'tenant') return false;
  return grants.some((grant) => {
    const [only, ...more] = grant;
    if (!only || more.length || only.scope !== acl.type) return false;
    return 'ids' in only && acl.ids.every((id) => only.ids.includes(id));
  });
}
