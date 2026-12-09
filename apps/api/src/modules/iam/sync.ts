// AD sync on the admin's interval (T-345, run by the worker): Keycloak imports the directory, then
// people and their groups land in orgs (syncOrganization). Only while `identity.ldap` is enabled.
import { readIdentitySettings } from '@lavin/settings';
import type { Pool } from 'pg';
import { keycloakDirectory, type ServiceLogin } from '../../../../../packages/http/src/index.ts';
import { syncOrganization } from '../orgs/index.ts';
import type { Directory } from './apply.ts';

export interface DirectorySyncDeps {
  pool: Pool;
  directory: Directory;
  tenantId: string;
}

/** The Keycloak Admin API client the worker uses (lavin-admin-api). */
export function adminDirectory(login: ServiceLogin): Directory {
  return keycloakDirectory(login);
}

/**
 * Syncs when the directory is on and `identity.sync_interval` has passed since `lastSyncMs`.
 * Returns the time of this sync, or `lastSyncMs` when nothing was due.
 */
export async function syncDirectoryWhenDue(
  deps: DirectorySyncDeps,
  lastSyncMs: number,
  now = Date.now(),
): Promise<number> {
  const settings = await readIdentitySettings(deps.pool);
  if (!settings.ldap?.enabled || now - lastSyncMs < settings.syncIntervalMs) return lastSyncMs;
  await syncOrganization(deps.pool, deps.directory, deps.tenantId);
  return now;
}
