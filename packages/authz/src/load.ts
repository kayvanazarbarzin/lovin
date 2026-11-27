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
): Promise<OrgContext | 'disabled' | null> {
  const result = await db.query<{
    id: string;
    business_unit_id: string | null;
    status: string;
    team_ids: string[];
  }>(
    `SELECT p.id::text, p.business_unit_id::text, p.status,
            coalesce(array_agg(t.id::text) FILTER (WHERE t.id IS NOT NULL), '{}') AS team_ids
       FROM orgs.user_profile p
       LEFT JOIN orgs.team_member m ON m.user_id = p.id
       LEFT JOIN orgs.team t ON t.id = m.team_id AND t.tenant_id = p.tenant_id
      WHERE p.tenant_id = $1 AND p.keycloak_sub = $2
      GROUP BY p.id`,
    [principal.tenantId, principal.subject],
  );
  const profile = result.rows[0];
  if (!profile) return null;
  if (profile.status !== 'active') return 'disabled';
  return {
    userId: profile.id,
    businessUnitId: profile.business_unit_id,
    teamIds: profile.team_ids,
  };
}

async function loadPermissionRows(
  db: Database,
  principal: AuthzPrincipal,
  org: OrgContext | null,
): Promise<PermissionRow[]> {
  const serviceId = principal.kind === 'service' ? (principal.clientId ?? null) : null;
  const result = await db.query<PermissionRow>(
    `SELECT rp.permission_key AS permission, rp.effect, rp.default_scope AS "permissionScope",
            p.max_scope AS "maxScope", b.scope_type AS "bindingScope",
            b.scope_id::text AS "bindingScopeId"
       FROM auth.role_binding b
       JOIN auth.role r ON r.id = b.role_id AND (r.tenant_id IS NULL OR r.tenant_id = b.tenant_id)
       JOIN auth.role_permission rp ON rp.role_id = r.id
       JOIN auth.permission p ON p.key = rp.permission_key
      WHERE b.tenant_id = $1
        AND (b.valid_until IS NULL OR b.valid_until > now())
        AND ((b.principal_type = 'user' AND b.principal_id = $2)
          OR (b.principal_type = 'group' AND b.principal_id = ANY($3::text[]))
          OR (b.principal_type = 'service' AND b.principal_id = $4))`,
    [principal.tenantId, org?.userId ?? null, principal.groups, serviceId],
  );
  return result.rows;
}

async function loadFieldPolicies(db: Database, tenantId: string): Promise<FieldPolicyRow[]> {
  const result = await db.query<FieldPolicyRow>(
    `SELECT entity, field, required_perm AS "requiredPermission", mode
       FROM auth.field_policy WHERE tenant_id = $1`,
    [tenantId],
  );
  return result.rows;
}
