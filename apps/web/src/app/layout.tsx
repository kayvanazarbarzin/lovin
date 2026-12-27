import { direction } from '@lavin/i18n';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { LocaleProvider } from '../features/shell/LocaleProvider.tsx';
import { MissingFiles } from '../features/shell/MissingFiles.tsx';
import { EARLY_INPUT } from '../lib/early-input.ts';
import { getLocale, getOverrides, getT, getWeekStart } from '../lib/locale.ts';
import { LOST_FILES } from '../lib/lost-files.ts';
import { SUBMIT_GUARD } from '../lib/submit-guard.ts';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('app.title') };
}

/** The browser's own bar takes the colour of the page header; the app has a light theme only. */
export const viewport: Viewport = { themeColor: '#ffffff', colorScheme: 'light' };

/**
 * `lang` and `dir` follow the signed-in user's language (T-342); signed out = Persian. Client
 * Components get the tenant's text overrides of that language too (T-344) and its week start
 * (T-348).
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, overrides, weekStart, t] = await Promise.all([
    getLocale(),
    getOverrides(),
    getWeekStart(),
    getT(),
  ]);
  return (
    <html lang={locale} dir={direction(locale)}>
      <body className="min-h-screen bg-subtle font-sans text-ink antialiased">
        {/* First in the body: it must listen before any field or form can be used. */}
        <script
          dangerouslySetInnerHTML={{ __html: `${LOST_FILES};${SUBMIT_GUARD};${EARLY_INPUT}` }}
        />
        <MissingFiles t={t} />
        <LocaleProvider locale={locale} overrides={overrides} weekStart={weekStart}>
          {children}
        </LocaleProvider>
      </body>
    </html>
  );
}
