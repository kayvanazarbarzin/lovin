'use client';
// The resolved UI language (T-342), the tenant's text overrides of it (T-344) and its first day of
// the week (`org.week_start`, T-348) for Client Components; the root layout provides them.
import { translator, type Locale, type Overrides } from '@lavin/i18n';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { WeekStart } from '@lavin/ui';

const NONE: Overrides = {};
const LocaleContext = createContext<{ locale: Locale; overrides: Overrides; weekStart: WeekStart }>(
  { locale: 'fa', overrides: NONE, weekStart: 'saturday' },
);

export function LocaleProvider(props: {
  locale: Locale;
  overrides?: Overrides;
  weekStart?: WeekStart;
  children: ReactNode;
}) {
  const { locale, overrides = NONE, weekStart = 'saturday' } = props;
  const value = useMemo(() => ({ locale, overrides, weekStart }), [locale, overrides, weekStart]);
  return <LocaleContext.Provider value={value}>{props.children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext).locale;
export const useWeekStart = () => useContext(LocaleContext).weekStart;

/** `t` bound to the current language and the tenant's overrides. */
export function useT() {
  const { locale, overrides } = useContext(LocaleContext);
  return useMemo(() => translator(locale, overrides), [locale, overrides]);
}
