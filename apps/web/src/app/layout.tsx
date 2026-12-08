import { direction } from '@lavin/i18n';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { LocaleProvider } from '../features/shell/LocaleProvider.tsx';
import { getLocale, getT } from '../lib/locale.ts';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('app.title') };
}

/** `lang` and `dir` follow the signed-in user's language (T-342); signed out = Persian. */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} dir={direction(locale)}>
      <body className="min-h-screen bg-subtle font-sans text-ink antialiased">
        <LocaleProvider locale={locale}>{children}</LocaleProvider>
      </body>
    </html>
  );
}
