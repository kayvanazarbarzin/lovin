// Realm roles the app keeps in step with a user's role bindings (T-346): only the admin roles, whose
// composite `mfa_required` makes OTP mandatory while the admin OTP setting is on (realm file).
// Realm roles grant nothing in the app itself; Lavin's own bindings stay the source of truth.
import type { AdminRequest } from './keycloak-identity.ts';

export const ADMIN_REALM_ROLES = ['super_admin', 'security_admin', 'system_admin'] as const;
export type AdminRealmRole = (typeof ADMIN_REALM_ROLES)[number];

interface RoleRepresentation {
  id: string;
  name: string;
}

export type AdminRoleSync =
  { kind: 'missing' } | { kind: 'synced'; added: AdminRealmRole[]; removed: AdminRealmRole[] };

type Init = { method: string; body?: unknown };

async function must(request: AdminRequest, path: string, init: Init, status: number) {
  const response = await request(path, init);
  if (response.status !== status)
    throw new Error(`Keycloak role request failed (HTTP ${response.status})`);
  return response;
}

const isAdminRole = (name: string): name is AdminRealmRole =>
  (ADMIN_REALM_ROLES as readonly string[]).includes(name);

/** Grants and removes admin realm roles so the user holds exactly `wanted` of them. */
async function syncAdminRoles(
  request: AdminRequest,
  userId: string,
  wanted: readonly AdminRealmRole[],
): Promise<AdminRoleSync> {
  const mappings = '/users/' + encodeURIComponent(userId) + '/role-mappings/realm';
  const response = await request(mappings, { method: 'GET' });
  // A Lavin profile whose subject Keycloak does not know (retired or test): nothing to keep in step.
  if (response.status === 404) return { kind: 'missing' };
  if (response.status !== 200)
    throw new Error(`Keycloak role request failed (HTTP ${response.status})`);
  const current = ((await response.json()) as RoleRepresentation[]).filter((role) =>
    isAdminRole(role.name),
  );
  const held = new Set(current.map((role) => role.name));
  const added = wanted.filter((name) => !held.has(name));
  const stale = current.filter((role) => !wanted.includes(role.name as AdminRealmRole));
  if (added.length > 0) {
    const roles = await Promise.all(
      added.map(async (name) => {
        const role = await must(request, '/roles/' + name, { method: 'GET' }, 200);
        return (await role.json()) as RoleRepresentation;
      }),
    );
    await must(request, mappings, { method: 'POST', body: roles }, 204);
  }
  if (stale.length > 0) await must(request, mappings, { method: 'DELETE', body: stale }, 204);
  return { kind: 'synced', added, removed: stale.map((role) => role.name as AdminRealmRole) };
}

/** Subjects that hold the realm role directly (paged by 100). */
async function roleHolders(request: AdminRequest, name: AdminRealmRole): Promise<string[]> {
  const holders: string[] = [];
  for (let first = 0; ; first += 100) {
    const path = `/roles/${name}/users?briefRepresentation=true&first=${first}&max=100`;
    const response = await must(request, path, { method: 'GET' }, 200);
    const page = (await response.json()) as { id: string }[];
    holders.push(...page.map((user) => user.id));
    if (page.length < 100) return holders;
  }
}

export function roleOperations(request: AdminRequest) {
  return {
    syncAdminRoles: (userId: string, wanted: readonly AdminRealmRole[]) =>
      syncAdminRoles(request, userId, wanted),
    roleHolders: (name: AdminRealmRole) => roleHolders(request, name),
  };
}
