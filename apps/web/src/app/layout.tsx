import { direction, t } from '@lavin/i18n';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = { title: t('app.title') };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fa" dir={direction('fa')}>
      <body className="min-h-screen bg-subtle font-sans text-ink antialiased">{children}</body>
    </html>
  );
}
