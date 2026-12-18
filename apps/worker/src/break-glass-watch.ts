// Break-glass sign-in watch (T-563): every minute the worker records the break-glass account's new
// Keycloak sign-ins (and failed ones) in the audit log; the ops gauge and the alert rule
// LavinBreakGlassSignIn take it from there. Off without lavin-admin-api
// (KEYCLOAK_ADMIN_API_CLIENT_SECRET), like the AD sync.
import { watchBreakGlass, type DirectorySyncDeps } from '@lavin/api';
import type { Running } from '@lavin/events';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const CHECK_MS = 60_000;

export function breakGlassWatch(deps: DirectorySyncDeps | null, health: Health): Running | null {
  if (!deps) return null;
  return startLoop({
    step: async () => {
      await watchBreakGlass(deps);
      return false;
    },
    idleMs: CHECK_MS,
    report: health.reporter('break-glass-watch'),
  });
}
