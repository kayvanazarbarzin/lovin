// The signed-in user's UI language (T-342) for Server Components: GET /me already resolved
// user choice → tenant `org.locale` → fa; without a session the UI is Persian.
import { isLocale, t, type Locale, type MessageKey } from '@lavin/i18n';
import { cookies } from 'next/headers';
import { SESSION_COOKIE } from './auth/flow.ts';
import { loadMe } from './me.ts';

export async function getLocale(): Promise<Locale> {
  // The root layout runs for public pages too (style guide, auth errors): without a session cookie
  // there is no session, so the BFF (Keycloak, Valkey) is not touched.
  if (!(await cookies()).has(SESSION_COOKIE)) return 'fa';
  const locale = (await loadMe())?.locale;
  return isLocale(locale) ? locale : 'fa';
}

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** `t` bound to the caller's language. */
export async function getT(): Promise<Translate> {
  const locale = await getLocale();
  return (key, params = {}) => t(key, params, locale);
}
