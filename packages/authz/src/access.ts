// Effective permissions of one principal (ADR-003 §Authorization). Pure: built from rows that
// load.ts reads, cached as JSON, and consulted by the guard, scopeFilter and applyFieldPolicy.
//
// A grant comes from one (role binding × role permission) pair and is the AND of up to three
// restrictions: the role permission's scope (relative to the user: their BU, teams, own, assigned),
// the permission's max_scope (same, as a clamp), and the binding's scope (a fixed BU/team id or a
// relative scope). A permission is the OR of its grants. Any deny removes the permission entirely.

export const SCOPE_TYPES = [
  'global',
  'tenant',
  'business_unit',
  'team',
  'assigned',
  'own',
] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];
export type FieldMode = 'hide' | 'mask';

export type Restriction =
  { scope: 'business_unit' | 'team'; ids: string[] } | { scope: 'assigned' | 'own' };

/** All restrictions must hold; `[]` means the whole tenant. */
export type Grant = Restriction[];

export interface Access {
  tenantId: string;
  /** `orgs.user_profile.id`; null for service accounts and users without a profile. */
  userId: string | null;
  /** The user's own business unit (membership, not a grant); absent for service accounts. */
  businessUnitId?: string | null;
  teamIds: string[];
  profile?: { displayName: string; locale: string | null };
  /** Allowed permissions only: denied and ungranted keys are absent (default deny). */
  grants: Record<string, Grant[]>;
  /** Fields this principal may not read: entity → field → mode. */
  redactions: Record<string, Record<string, FieldMode>>;
}

/** Who is asking; `clientId` (token `azp`) identifies service accounts. */
export interface AuthzPrincipal {
  kind: 'user' | 'service';
  subject: string;
  tenantId: string;
  clientId?: string;
  groups: string[];
  issuedAt?: number;
}

export interface OrgContext {
  userId: string;
  businessUnitId: string | null;
  teamIds: string[];
  profile?: Access['profile'];
}

export interface PermissionRow {
  permission: string;
  effect: 'allow' | 'deny';
  /** `auth.role_permission.default_scope` */
  permissionScope: ScopeType;
  /** `auth.permission.max_scope` (free text in the schema; unknown values grant nothing). */
  maxScope: string;
  bindingScope: ScopeType;
  bindingScopeId: string | null;
}

export interface FieldPolicyRow {
  entity: string;
  field: string;
  requiredPermission: string;
  mode: FieldMode;
}

export interface AccessInput {
  tenantId: string;
  org: OrgContext | null;
  rows: PermissionRow[];
  fieldPolicies: FieldPolicyRow[];
}

export class AuthzDeniedError extends Error {
  readonly permission: string;

  constructor(permission: string) {
    super(`permission denied: ${permission}`);
    this.name = 'AuthzDeniedError';
    this.permission = permission;
  }
}

export function buildAccess(input: AccessInput): Access {
  const denied = new Set(
    input.rows.filter((row) => row.effect === 'deny').map((row) => row.permission),
  );
  const grants: Record<string, Grant[]> = {};
  for (const row of input.rows) {
    if (denied.has(row.permission)) continue;
    const grant = grantFor(row, input.org);
    if (grant) addGrant(grants, row.permission, grant);
  }
  const redactions: Access['redactions'] = {};
  for (const policy of input.fieldPolicies) {
    if (Object.hasOwn(grants, policy.requiredPermission)) continue;
    redactions[policy.entity] = { ...redactions[policy.entity], [policy.field]: policy.mode };
  }
  return {
    tenantId: input.tenantId,
    userId: input.org?.userId ?? null,
    businessUnitId: input.org?.businessUnitId ?? null,
    teamIds: input.org?.teamIds ?? [],
    ...(input.org?.profile ? { profile: input.org.profile } : {}),
    grants,
    redactions,
  };
}

export function emptyAccess(tenantId: string): Access {
  return { tenantId, userId: null, teamIds: [], grants: {}, redactions: {} };
}

export function hasPermission(access: Access, permission: string): boolean {
  return (grantsOf(access, permission)?.length ?? 0) > 0;
}

/** Throws `AuthzDeniedError` unless the principal holds `permission` at some scope. */
export function requirePermission(access: Access, permission: string): void {
  if (!hasPermission(access, permission)) throw new AuthzDeniedError(permission);
}

export function grantsOf(access: Access, permission: string): Grant[] | undefined {
  return Object.hasOwn(access.grants, permission) ? access.grants[permission] : undefined;
}

/** null = the grant can never match (e.g. team scope for a user without teams): fail closed. */
function grantFor(row: PermissionRow, org: OrgContext | null): Grant | null {
  const binding: Restriction[] | null =
    (row.bindingScope === 'business_unit' || row.bindingScope === 'team') && row.bindingScopeId
      ? [{ scope: row.bindingScope, ids: [row.bindingScopeId] }]
      : relative(row.bindingScope, org);
  const parts = [relative(row.permissionScope, org), relative(row.maxScope, org), binding];
  if (parts.some((part) => part === null)) return null;
  return parts.flatMap((part) => part ?? []);
}

function relative(scope: string, org: OrgContext | null): Restriction[] | null {
  switch (scope) {
    case 'global':
    case 'tenant':
      return [];
    case 'business_unit':
      return org?.businessUnitId ? [{ scope, ids: [org.businessUnitId] }] : null;
    case 'team':
      return org?.teamIds.length ? [{ scope, ids: org.teamIds }] : null;
    case 'assigned':
    case 'own':
      return org ? [{ scope }] : null;
    default:
      return null;
  }
}

function addGrant(grants: Record<string, Grant[]>, permission: string, grant: Grant): void {
  const list = grants[permission] ?? [];
  if (list.some((existing) => existing.length === 0)) return; // already tenant-wide
  if (grant.length === 0) {
    grants[permission] = [[]];
    return;
  }
  const key = JSON.stringify(grant);
  if (!list.some((existing) => JSON.stringify(existing) === key)) list.push(grant);
  grants[permission] = list;
}
