'use client';
// The resolved UI language for Client Components (T-342); the root layout provides it.
import { t, type Locale, type MessageKey } from '@lavin/i18n';
import { createContext, useContext, type ReactNode } from 'react';

const LocaleContext = createContext<Locale>('fa');

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext);

/** `t` bound to the current language. */
export function useT() {
  const locale = useLocale();
  return (key: MessageKey, params: Record<string, string | number> = {}) => t(key, params, locale);
}
