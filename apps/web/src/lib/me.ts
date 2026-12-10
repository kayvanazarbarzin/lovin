// The signed-in user's /me, fetched once per request (layout and page share it).
import type { WeekStart } from '@lavin/ui';
import { cache } from 'react';
import { apiFetch, currentSession } from './session.ts';

export interface Me {
  id?: string;
  display_name?: string;
  /** Resolved UI language (T-342): user choice → tenant `org.locale` → fa. */
  locale?: string;
  /** The tenant's first day of the week (`org.week_start`, T-348). */
  week_start?: WeekStart;
  teams?: string[];
  permissions: Record<string, string>;
}

/** Null without a session, or when the API is unreachable or refuses. */
export const loadMe = cache(async (): Promise<Me | null> => {
  const session = await currentSession();
  if (!session) return null;
  const response = await apiFetch(session, '/me').catch(() => null);
  return response?.ok ? ((await response.json()) as Me) : null;
});
