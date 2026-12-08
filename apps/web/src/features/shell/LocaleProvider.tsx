'use client';
// The resolved UI language (T-342) and the tenant's text overrides of it (T-344) for Client
// Components; the root layout provides both.
import { translator, type Locale, type Overrides } from '@lavin/i18n';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

const NONE: Overrides = {};
const LocaleContext = createContext<{ locale: Locale; overrides: Overrides }>({
  locale: 'fa',
  overrides: NONE,
});

export function LocaleProvider(props: {
  locale: Locale;
  overrides?: Overrides;
  children: ReactNode;
}) {
  const { locale, overrides = NONE } = props;
  const value = useMemo(() => ({ locale, overrides }), [locale, overrides]);
  return <LocaleContext.Provider value={value}>{props.children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext).locale;

/** `t` bound to the current language and the tenant's overrides. */
export function useT() {
  const { locale, overrides } = useContext(LocaleContext);
  return useMemo(() => translator(locale, overrides), [locale, overrides]);
}
