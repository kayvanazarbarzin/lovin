'use client';
// The resolved UI language for Client Components (T-342); the root layout provides it.
import { translator, type Locale } from '@lavin/i18n';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

const LocaleContext = createContext<Locale>('fa');

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext);

/** `t` bound to the current language. */
export function useT() {
  const locale = useLocale();
  return useMemo(() => translator(locale), [locale]);
}
