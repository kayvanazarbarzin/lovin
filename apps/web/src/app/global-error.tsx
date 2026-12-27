'use client';
// Takes the place of the root layout when that fails, as when the session store is away (T-623).
// The user's language is then unknown: Persian, as for a visitor.
import PageError from './error.tsx';
import './globals.css';

export default function GlobalError() {
  return (
    <html lang="fa" dir="rtl">
      <body className="min-h-screen bg-subtle font-sans text-ink antialiased">
        <PageError />
      </body>
    </html>
  );
}
