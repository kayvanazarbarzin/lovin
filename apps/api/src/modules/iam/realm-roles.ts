// Keeps the admin realm roles of a user in step with their bindings (T-346): a direct binding of a
// template role super_admin, security_admin or system_admin gives the Keycloak role of the same
// name, whose composite `mfa_required` makes OTP mandatory while `identity.admin_otp` is on.
// Retried by the consumer until Keycloak accepts it; the break-glass account is the realm file's.
import type { EventHandler } from '@lavin/events';
import { ADMIN_REALM_ROLES, type AdminRealmRole } from '../../../../../packages/http/src/index.ts';
import type { Directory } from './apply.ts';
import { BINDING_AGGREGATE } from './binding-store.ts';
import { findUser, isBreakGlass } from './bindings.ts';

export function onRolesChanged(directory: Pick<Directory, 'syncAdminRoles'>): EventHandler {
  return async (event, tx) => {
    if (event.aggregate_type !== BINDING_AGGREGATE) return;
    const user = await findUser(tx, event.tenant_id, event.aggregate_id);
    if (!user || (await isBreakGlass(tx, event.tenant_id, user))) return;
    const { rows } = await tx.query<{ key: AdminRealmRole }>(
      `SELECT DISTINCT r.key FROM auth.role_binding b
         JOIN auth.role r ON r.id = b.role_id AND r.tenant_id IS NULL
        WHERE b.tenant_id = $1 AND b.principal_type = 'user' AND b.principal_id = $2
          AND (b.valid_until IS NULL OR b.valid_until > now()) AND r.key = ANY($3::text[])`,
      [event.tenant_id, user.id, [...ADMIN_REALM_ROLES]],
    );
    await directory.syncAdminRoles(
      user.keycloak_sub,
      rows.map((row) => row.key),
    );
  };
}
