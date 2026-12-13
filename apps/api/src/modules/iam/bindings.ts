// Reads behind GET /admin/users/{id}/roles (T-346): a user's direct bindings, the roles and scopes
// they may be given, and the pending dual-approval request. Group and AD bindings are not shown.
import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { USER_COLUMNS } from './users.ts';
import type { BindingInput, RolesView, UserSummary } from './user-schema.ts';
import { SERVICE_ROLE_PREFIX } from './service-grants.ts';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export const CHANGE_KIND = 'role_binding.set';

export interface BindingRow {
  id: string;
  role_id: string;
  scope_type: BindingInput['scope_type'];
  scope_id: string | null;
  valid_until: string | null;
}

export type Profile = UserSummary & { keycloak_sub: string };

export async function findUser(db: Queryable, tenantId: string, userId: string) {
  const { rows } = await db.query<Profile>(
    `SELECT ${USER_COLUMNS}, p.keycloak_sub FROM orgs.user_profile p
      WHERE p.tenant_id = $1 AND p.id = $2 AND p.source <> 'service'`,
    [tenantId, userId],
  );
  return rows[0] ?? null;
}

/** The break-glass account keeps super_admin: its binding is owned by the installer (T-013). */
export async function isBreakGlass(db: Queryable, tenantId: string, user: Profile) {
  const { rows } = await db.query<{ fixed: boolean }>(
    'SELECT break_glass_sub = $2 AS fixed FROM orgs.tenant WHERE id = $1',
    [tenantId, user.keycloak_sub],
  );
  return rows[0]?.fixed === true;
}

export async function currentBindings(db: Queryable, tenantId: string, userId: string) {
  const { rows } = await db.query<BindingRow>(
    `SELECT id, role_id, scope_type::text AS scope_type, scope_id,
            to_char(valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS valid_until
       FROM auth.role_binding
      WHERE tenant_id = $1 AND principal_type = 'user' AND principal_id = $2
        AND (valid_until IS NULL OR valid_until > now())
      ORDER BY created_at, id`,
    [tenantId, userId],
  );
  return rows;
}

export const bindingKey = (binding: Pick<BindingRow, 'role_id' | 'scope_type' | 'scope_id'>) =>
  `${binding.role_id}|${binding.scope_type}|${binding.scope_id ?? ''}`;

/** Changes whenever a binding of the user is added, removed or changed. */
export function bindingEtag(bindings: readonly BindingRow[]): string {
  const keys = bindings.map((row) => `${row.id}|${bindingKey(row)}|${row.valid_until ?? ''}`);
  return createHash('sha256').update(keys.sort().join('\n')).digest('base64url').slice(0, 22);
}

export async function roleChoices(db: Queryable, tenantId: string) {
  const { rows } = await db.query<RolesView['choices']['roles'][number]>(
    `SELECT r.id, r.key, r.name_fa AS name,
            EXISTS (SELECT 1 FROM auth.role_permission rp
                      JOIN auth.permission p ON p.key = rp.permission_key
                     WHERE rp.role_id = r.id AND rp.effect = 'allow' AND p.sensitive) AS sensitive
       FROM auth.role r
      -- A service role (a plugin's, T-545) belongs to its client and is never given to a person.
      WHERE (r.tenant_id IS NULL OR r.tenant_id = $1) AND r.key NOT LIKE $2
      ORDER BY r.tenant_id NULLS FIRST, r.key`,
    [tenantId, `${SERVICE_ROLE_PREFIX}%`],
  );
  return rows;
}

// Queries run one after another: `db` may be a transaction's single client.
export async function scopeChoices(db: Queryable, tenantId: string) {
  const units = await db.query<{ id: string; name: string }>(
    'SELECT id, name FROM orgs.business_unit WHERE tenant_id = $1 ORDER BY name, id',
    [tenantId],
  );
  const teams = await db.query<{ id: string; name: string; business_unit_id: string }>(
    'SELECT id, name, business_unit_id FROM orgs.team WHERE tenant_id = $1 ORDER BY name, id',
    [tenantId],
  );
  return { business_units: units.rows, teams: teams.rows };
}

export interface PendingChange {
  id: string;
  requested_by: string;
  created_at: string;
  payload: { user_id: string; base: string; bindings: BindingInput[] };
}

export async function pendingChange(db: Queryable, tenantId: string, userId: string) {
  const { rows } = await db.query<PendingChange>(
    `SELECT id, requested_by, payload,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM auth.change_request
      WHERE tenant_id = $1 AND kind = $2 AND status = 'pending' AND payload->>'user_id' = $3
      ORDER BY created_at DESC LIMIT 1`,
    [tenantId, CHANGE_KIND, userId],
  );
  return rows[0] ?? null;
}

export async function rolesView(
  db: Queryable,
  tenantId: string,
  user: Profile,
): Promise<RolesView> {
  const [bindings, roles, scopes, pending] = await Promise.all([
    currentBindings(db, tenantId, user.id),
    roleChoices(db, tenantId),
    scopeChoices(db, tenantId),
    pendingChange(db, tenantId, user.id),
  ]);
  const { keycloak_sub: _subject, ...summary } = user;
  return {
    user: summary,
    etag: bindingEtag(bindings),
    bindings,
    pending: pending && {
      id: pending.id,
      requested_by: pending.requested_by,
      created_at: pending.created_at,
      bindings: pending.payload.bindings,
    },
    choices: { roles, ...scopes },
  };
}
