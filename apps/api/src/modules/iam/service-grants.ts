// Grants of a service principal that is not a first-party service: a plugin's client (T-545,
// ADR-012 §4). iam owns the auth.* tables (AGENTS §4), so the plugins module calls these inside its
// own transaction and writes its own audit rows and events. The role `service.<name>` holds exactly
// the given permissions at default scope tenant; the one binding narrows it to the tenant, a unit or
// a team. Roles under SERVICE_ROLE_PREFIX are never offered to people (`roleChoices`).
import type { ClientBase } from 'pg';

export const SERVICE_ROLE_PREFIX = 'service.';

export interface ServiceGrant {
  tenantId: string;
  /** The client id (azp) the binding is for. */
  clientId: string;
  /** Role key after the prefix, e.g. `plugin.acme.lead-sync`. */
  name: string;
  displayName: string;
  permissions: string[];
  scope_type: 'tenant' | 'business_unit' | 'team';
  scope_id: string | null;
  /** null for a grant made by the install (T-559), not by a person. */
  grantedBy: string | null;
}

const unbind = (tx: ClientBase, tenantId: string, clientId: string) =>
  tx.query(
    `DELETE FROM auth.role_binding
      WHERE tenant_id = $1 AND principal_type = 'service' AND principal_id = $2`,
    [tenantId, clientId],
  );

async function serviceRole(tx: ClientBase, grant: ServiceGrant) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, key) DO UPDATE SET name_fa = EXCLUDED.name_fa,
       version = auth.role.version + 1
     RETURNING id`,
    [grant.tenantId, SERVICE_ROLE_PREFIX + grant.name, grant.displayName],
  );
  const roleId = rows[0]?.id ?? '';
  await tx.query('DELETE FROM auth.role_permission WHERE role_id = $1', [roleId]);
  await tx.query(
    `INSERT INTO auth.role_permission (role_id, permission_key, effect, default_scope)
     SELECT $1, key, 'allow', 'tenant' FROM unnest($2::text[]) AS key`,
    [roleId, grant.permissions],
  );
  return roleId;
}

/** Replaces the client's binding with one to its own role holding exactly `permissions`. */
export async function setServiceGrant(tx: ClientBase, grant: ServiceGrant) {
  const roleId = await serviceRole(tx, grant);
  await unbind(tx, grant.tenantId, grant.clientId);
  await tx.query(
    `INSERT INTO auth.role_binding
       (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id, granted_by)
     VALUES ($1, 'service', $2, $3, $4::auth.scope_type, $5, $6)`,
    [grant.tenantId, grant.clientId, roleId, grant.scope_type, grant.scope_id, grant.grantedBy],
  );
  return roleId;
}

/** Removes the client's binding and its service role (a person's role is never touched). */
export async function removeServiceGrant(
  tx: ClientBase,
  input: { tenantId: string; clientId: string; roleId: string },
) {
  await unbind(tx, input.tenantId, input.clientId);
  await tx.query('DELETE FROM auth.role WHERE id = $1 AND tenant_id = $2 AND key LIKE $3', [
    input.roleId,
    input.tenantId,
    `${SERVICE_ROLE_PREFIX}%`,
  ]);
}

/** A dual-approval request outside iam (ADR-003 §8), waiting for another holder. */
export async function openChangeRequest(
  tx: ClientBase,
  input: { tenantId: string; kind: string; payload: object; requestedBy: string },
) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO auth.change_request (tenant_id, kind, payload, requested_by)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [input.tenantId, input.kind, JSON.stringify(input.payload), input.requestedBy],
  );
  return rows[0]?.id ?? '';
}

export function closeChangeRequest(
  tx: ClientBase,
  input: { id: string; status: 'applied' | 'rejected' | 'expired'; decidedBy: string },
) {
  return tx.query(
    `UPDATE auth.change_request SET status = $2, decided_at = now(),
            approved_by = CASE WHEN $2 = 'applied' THEN $3::uuid END
      WHERE id = $1 AND status = 'pending'`,
    [input.id, input.status, input.decidedBy],
  );
}
