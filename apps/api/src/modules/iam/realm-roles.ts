// Keeps the admin realm roles of a user in step with what grants them in Lavin (T-346, T-347): a
// direct binding of template role super_admin, security_admin or system_admin, or (AD profiles) a
// group mapping of one, gives the Keycloak role of the same name, whose composite `mfa_required`
// makes OTP mandatory while `identity.admin_otp` is on. Retried by the consumer until Keycloak
// accepts it; the break-glass account is the realm file's.
import type { EventHandler } from '@lavin/events';
import type { ClientBase } from 'pg';
import { ADMIN_REALM_ROLES, type AdminRealmRole } from '../../../../../packages/http/src/index.ts';
import type { Directory } from './apply.ts';
import { BINDING_AGGREGATE } from './binding-store.ts';
import { findUser, isBreakGlass } from './bindings.ts';
import { MAPPING_AGGREGATE } from './group-change.ts';

type RoleDirectory = Pick<Directory, 'syncAdminRoles' | 'roleHolders'>;

// Mapping `m` matches profile `p`: directory DNs compare case-insensitively and a group name also
// matches its top-level path, as in packages/authz `loadAccess`.
const GROUP_MATCH = `EXISTS (SELECT 1 FROM unnest(p.directory_groups) g
  WHERE (CASE WHEN m.group_ref ~* '^cn=' THEN lower(m.group_ref) ELSE m.group_ref END)
        IN (CASE WHEN g ~* '^cn=' THEN lower(g) ELSE g END, '/' || g))`;

const WANTED_ROLES = `
  SELECT r.key FROM auth.role_binding b JOIN auth.role r ON r.id = b.role_id AND r.tenant_id IS NULL
   WHERE b.tenant_id = $1 AND b.principal_type = 'user' AND b.principal_id = $2::text
     AND (b.valid_until IS NULL OR b.valid_until > now()) AND r.key = ANY($3::text[])
  UNION
  SELECT r.key FROM auth.group_role_mapping m
    JOIN auth.role r ON r.id = m.role_id AND r.tenant_id IS NULL
    JOIN orgs.user_profile p ON p.id = $2::uuid AND p.tenant_id = m.tenant_id AND p.source = 'ad'
   WHERE m.tenant_id = $1 AND r.key = ANY($3::text[]) AND ${GROUP_MATCH}`;

async function syncUser(
  directory: RoleDirectory,
  tx: ClientBase,
  user: { tenantId: string; userId: string },
) {
  const profile = await findUser(tx, user.tenantId, user.userId);
  if (!profile || (await isBreakGlass(tx, user.tenantId, profile))) return;
  const { rows } = await tx.query<{ key: AdminRealmRole }>(WANTED_ROLES, [
    user.tenantId,
    profile.id,
    [...ADMIN_REALM_ROLES],
  ]);
  await directory.syncAdminRoles(
    profile.keycloak_sub,
    rows.map((row) => row.key),
  );
}

/**
 * Whom a changed mapping can concern: AD profiles an admin mapping now matches, and profiles that
 * hold an admin realm role (a removed mapping is gone from the database).
 */
async function mappedCandidates(directory: RoleDirectory, tx: ClientBase, tenantId: string) {
  const holders: string[] = [];
  for (const role of ADMIN_REALM_ROLES) holders.push(...(await directory.roleHolders(role)));
  const { rows } = await tx.query<{ id: string }>(
    `SELECT p.id FROM orgs.user_profile p
      WHERE p.tenant_id = $1 AND p.source IN ('ad', 'local')
        AND (p.keycloak_sub = ANY($2::text[]) OR (p.source = 'ad' AND EXISTS (
              SELECT 1 FROM auth.group_role_mapping m JOIN auth.role r ON r.id = m.role_id
               WHERE m.tenant_id = p.tenant_id AND r.tenant_id IS NULL AND r.key = ANY($3::text[])
                 AND ${GROUP_MATCH})))`,
    [tenantId, holders, [...ADMIN_REALM_ROLES]],
  );
  return rows.map((row) => row.id);
}

export function onRolesChanged(directory: RoleDirectory): EventHandler {
  return async (event, tx) => {
    const tenantId = event.tenant_id;
    if (event.aggregate_type === BINDING_AGGREGATE || event.aggregate_type === 'user_profile')
      return syncUser(directory, tx, { tenantId, userId: event.aggregate_id });
    if (event.aggregate_type !== MAPPING_AGGREGATE) return;
    for (const userId of await mappedCandidates(directory, tx, tenantId))
      await syncUser(directory, tx, { tenantId, userId });
  };
}
