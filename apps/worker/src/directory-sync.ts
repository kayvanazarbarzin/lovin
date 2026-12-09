// AD sync (T-345): every minute the worker checks the admin's `identity.ldap` and
// `identity.sync_interval`; when the directory is on and the interval has passed, Keycloak imports
// AD and people and groups land in orgs. A failed sync is retried with backoff. Off without
// lavin-admin-api (KEYCLOAK_ADMIN_API_CLIENT_SECRET).
import { syncDirectoryWhenDue, type DirectorySyncDeps } from '@lavin/api';
import type { Running } from '@lavin/events';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const CHECK_MS = 60_000;

export function directorySync(deps: DirectorySyncDeps | null, health: Health): Running | null {
  if (!deps) return null;
  let lastSyncMs = 0;
  return startLoop({
    step: async () => {
      lastSyncMs = await syncDirectoryWhenDue(deps, lastSyncMs);
      return false;
    },
    idleMs: CHECK_MS,
    report: health.reporter('directory-sync'),
  });
}
