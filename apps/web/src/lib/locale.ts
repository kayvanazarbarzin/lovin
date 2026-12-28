// The signed-in user's UI language (T-342) and the tenant's text overrides of it (T-344) for Server
// Components: GET /me already resolved user choice → tenant `org.locale` → fa; without a session
// the UI is Persian with the bundle texts.
import { isLocale, translator, type Locale, type Overrides, type Translate } from '@lavin/i18n';
import type { WeekStart } from '@lavin/ui';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { SESSION_COOKIE } from './auth/flow.ts';
import { loadMe } from './me.ts';
import { apiFetch, currentSession } from './session.ts';

export async function getLocale(): Promise<Locale> {
  // The root layout runs for public pages too (style guide, auth errors): without a session cookie
  // there is no session, so the BFF (Keycloak, Valkey) is not touched.
  if (!(await cookies()).has(SESSION_COOKIE)) return 'fa';
  const locale = (await loadMe())?.locale;
  return isLocale(locale) ? locale : 'fa';
}

/** The tenant's first day of the week (T-348); Saturday signed out or when /me fails. */
export async function getWeekStart(): Promise<WeekStart> {
  if (!(await cookies()).has(SESSION_COOKIE)) return 'saturday';
  return (await loadMe())?.week_start ?? 'saturday';
}

/** Read on every page load, so an admin's edit shows without a restart; bundle texts on error. */
export const getOverrides = cache(async (): Promise<Overrides> => {
  if (!(await cookies()).has(SESSION_COOKIE)) return {};
  const [session, locale] = await Promise.all([currentSession(), getLocale()]);
  if (!session) return {};
  const response = await apiFetch(session, `/translations/${locale}`).catch(() => null);
  return response?.ok ? ((await response.json()) as Overrides) : {};
});

/** `t` bound to the caller's language and the tenant's overrides of it. */
export async function getT(): Promise<Translate> {
  const [locale, overrides] = await Promise.all([getLocale(), getOverrides()]);
  return translator(locale, overrides);
}

/** For a page that must also come while the session store is away (T-624): then it is Persian. */
export async function getLocaleAndT(): Promise<{ locale: Locale; t: Translate }> {
  try {
    return { locale: await getLocale(), t: await getT() };
  } catch {
    return { locale: 'fa', t: translator('fa') };
  }
}
