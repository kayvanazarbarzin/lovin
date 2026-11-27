import type { PoolClient } from 'pg';

/** Called only by the installer while it holds the tenant row lock in the caller's transaction. */
export async function bindBootstrapAdmin(tx: PoolClient, tenantId: string, userId: string) {
  const role = await tx.query<{ id: string }>(
    "SELECT id FROM auth.role WHERE tenant_id IS NULL AND is_template AND key='super_admin'",
  );
  const roleId = role.rows[0]?.id;
  if (!roleId) throw new Error('super_admin template missing: run pnpm authz:seed');
  await tx.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1,'user',$2,$3,'tenant' WHERE NOT EXISTS (
       SELECT 1 FROM auth.role_binding WHERE tenant_id=$1 AND principal_type='user'
       AND principal_id=$2 AND role_id=$3 AND scope_type='tenant' AND valid_until IS NULL)`,
    [tenantId, userId, roleId],
  );
  return roleId;
}
