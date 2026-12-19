// Server-side reads of the caller's notifications (T-568). The API binds every read to the caller's
// own profile; `null` means it refused (403: no profile, e.g. a service client).
import { cache } from 'react';
import type { Session } from '../../lib/auth/store.ts';
import { loadMe } from '../../lib/me.ts';
import { apiFetch, currentSession } from '../../lib/session.ts';
import type { Filter, Notification, Preference } from './model.ts';

/** The bell reads at most this many unread notifications (the API's page limit). */
const BELL_LIMIT = 100;

async function items<T>(session: Session, path: string): Promise<T[] | null> {
  const response = await apiFetch(session, path);
  if (response.status === 403) return null;
  if (!response.ok)
    throw new Error(`notifications ${path.split('?')[0] ?? ''}: ${response.status}`);
  return ((await response.json()) as { items: T[] }).items;
}

export function loadNotifications(session: Session, filter: Filter) {
  const unread = filter === 'unread' ? '&unread=true' : '';
  return items<Notification>(session, `/notifications?limit=50${unread}`);
}

export function loadPreferences(session: Session) {
  return items<Preference>(session, '/me/notification-preferences');
}

/** Unread count; `null` when it cannot be read (no session or profile, API unreachable or refusing). */
export async function readUnreadCount(): Promise<number | null> {
  // Without a profile (`/me` has no id) the API refuses and audits it: not on every page load.
  const [session, me] = await Promise.all([currentSession(), loadMe()]);
  if (!session || !me?.id) return null;
  const response = await apiFetch(session, `/notifications?unread=true&limit=${BELL_LIMIT}`).catch(
    () => null,
  );
  if (!response?.ok) return null;
  return ((await response.json()) as { items: unknown[] }).items.length;
}

/** Unread count for the header, once per request; 0 when it cannot be read. */
export const loadUnreadCount = cache(async (): Promise<number> => (await readUnreadCount()) ?? 0);
