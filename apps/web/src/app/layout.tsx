import { direction } from '@lavin/i18n';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { LocaleProvider } from '../features/shell/LocaleProvider.tsx';
import { getLocale, getOverrides, getT, getWeekStart } from '../lib/locale.ts';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('app.title') };
}

/**
 * `lang` and `dir` follow the signed-in user's language (T-342); signed out = Persian. Client
 * Components get the tenant's text overrides of that language too (T-344) and its week start
 * (T-348).
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, overrides, weekStart] = await Promise.all([
    getLocale(),
    getOverrides(),
    getWeekStart(),
  ]);
  return (
    <html lang={locale} dir={direction(locale)}>
      <body className="min-h-screen bg-subtle font-sans text-ink antialiased">
        <LocaleProvider locale={locale} overrides={overrides} weekStart={weekStart}>
          {children}
        </LocaleProvider>
      </body>
    </html>
  );
}
