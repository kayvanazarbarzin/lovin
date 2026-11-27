// Reads a principal's role bindings (user, token groups, service client), org context and the
// tenant's field policies from Postgres, then builds its Access. Expired bindings are ignored.
import type { Pool } from 'pg';
import {
  buildAccess,
  emptyAccess,
  type Access,
  type AuthzPrincipal,
  type FieldPolicyRow,
  type OrgContext,
  type PermissionRow,
} from './access.ts';

export type Database = Pick<Pool, 'query'>;
type Profile = OrgContext & { groups: string[] | null; fromDirectory: boolean };

export async function loadAccess(db: Database, principal: AuthzPrincipal): Promise<Access> {
  const org = principal.kind === 'user' ? await loadOrg(db, principal) : null;
  if (org === 'disabled') return emptyAccess(principal.tenantId);
  const [rows, fieldPolicies] = await Promise.all([
    loadPermissionRows(db, principal, org),
    loadFieldPolicies(db, principal.tenantId),
  ]);
  return buildAccess({ tenantId: principal.tenantId, org, rows, fieldPolicies });
}

/** null = no profile yet (only group bindings apply); 'disabled' = no access at all. */
async function loadOrg(
  db: Database,
  principal: AuthzPrincipal,
): Promise<Profile | 'disabled' | null> {
  const result = await db.query<{
    id: string;
    business_unit_id: string | null;
    status: string;
    team_ids: string[];
    directory_groups: string[] | null;
    source: string;
    display_name: string;
    locale: string | null;
  }>(
    `SELECT p.id::text, p.business_unit_id::text, p.directory_groups, p.source, p.display_name, p.locale,
            CASE WHEN p.directory_active AND tenant.status = 'active' THEN p.status ELSE 'disabled' END AS status,
            coalesce(array_agg(t.id::text ORDER BY t.id) FILTER (WHERE t.id IS NOT NULL), '{}') AS team_ids
       FROM orgs.user_profile p
       JOIN orgs.tenant tenant ON tenant.id = p.tenant_id
       LEFT JOIN orgs.team_member m ON m.user_id = p.id
       LEFT JOIN orgs.team t ON t.id = m.team_id AND t.tenant_id = p.tenant_id
      WHERE p.tenant_id = $1 AND p.keycloak_sub = $2
      GROUP BY p.id, tenant.status`,
    [principal.tenantId, principal.subject],
  );
  const profile = result.rows[0];
  if (!profile) return null;
  if (profile.status !== 'active') return 'disabled';
  return {
    userId: profile.id,
    businessUnitId: profile.business_unit_id,
    teamIds: profile.team_ids,
    groups: profile.directory_groups,
    fromDirectory: profile.source === 'ad',
    profile: { displayName: profile.display_name, locale: profile.locale },
  };
}

async function loadPermissionRows(
  db: Database,
  principal: AuthzPrincipal,
  org: Profile | null,
): Promise<PermissionRow[]> {
  const serviceId = principal.kind === 'service' ? (principal.clientId ?? null) : null;
  const groups = org?.groups ?? principal.groups;
  const result = await db.query<PermissionRow>(PERMISSION_ROWS, [
    principal.tenantId,
    org?.userId ?? null,
    groups,
    serviceId,
    org?.fromDirectory ?? false,
    directoryRefs(groups),
  ]);
  return result.rows;
}

/** AD DNs compare case-insensitively; a Keycloak group name also matches its top-level path. */
function directoryRefs(groups: string[]): string[] {
  return groups.flatMap((ref) => {
    if (/^cn=/i.test(ref)) return [ref.toLowerCase()];
    return ref.startsWith('/') ? [ref] : [ref, `/${ref}`];
  });
}

// Directory mappings apply only to AD-sourced profiles, using the groups of the last sync/login.
const PERMISSION_ROWS = `
  WITH bindings AS (
    SELECT tenant_id, role_id, scope_type, scope_id FROM auth.role_binding
    WHERE tenant_id = $1 AND (valid_until IS NULL OR valid_until > now())
      AND ((principal_type = 'user' AND principal_id = $2)
        OR (principal_type = 'group' AND principal_id = ANY($3::text[]))
        OR (principal_type = 'service' AND principal_id = $4))
    UNION ALL
    SELECT tenant_id, role_id, scope_type, scope_id FROM auth.group_role_mapping
    WHERE tenant_id = $1 AND $5::boolean
      AND (CASE WHEN lower(left(group_ref, 3)) = 'cn=' THEN lower(group_ref) ELSE group_ref END) = ANY($6::text[])
      AND ((scope_type IN ('business_unit','team')) = (scope_id IS NOT NULL))
  )
  SELECT rp.permission_key AS permission, rp.effect, rp.default_scope AS "permissionScope",
         p.max_scope AS "maxScope", b.scope_type AS "bindingScope",
         b.scope_id::text AS "bindingScopeId"
    FROM bindings b
    JOIN auth.role r ON r.id = b.role_id AND (r.tenant_id IS NULL OR r.tenant_id = b.tenant_id)
    JOIN auth.role_permission rp ON rp.role_id = r.id
    JOIN auth.permission p ON p.key = rp.permission_key`;

async function loadFieldPolicies(db: Database, tenantId: string): Promise<FieldPolicyRow[]> {
  const result = await db.query<FieldPolicyRow>(
    `SELECT entity, field, required_perm AS "requiredPermission", mode
       FROM auth.field_policy WHERE tenant_id = $1`,
    [tenantId],
  );
  return result.rows;
}
