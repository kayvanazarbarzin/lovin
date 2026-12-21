// Reads the caller's scheduled calls (T-591) for a page. `null` when the list cannot be shown: the
// feature is off (404) or the caller lacks `cti.call.dial` (403).
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import type { Related } from './schedule-call-model.ts';
import { scheduledCallsPath, type ScheduledCall } from './scheduled-calls-model.ts';

export async function loadScheduledCalls(
  session: Session,
  related?: Related,
): Promise<ScheduledCall[] | null> {
  const response = await apiFetch(session, scheduledCallsPath(related));
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`scheduled calls: ${response.status}`);
  return ((await response.json()) as { items: ScheduledCall[] }).items;
}
