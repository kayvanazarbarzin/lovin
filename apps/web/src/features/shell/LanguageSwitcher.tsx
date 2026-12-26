'use client';
// Header language switcher (T-342): each language is named in itself; the current one is pressed.
import { LOCALES, type Locale } from '@lavin/i18n';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { chooseLocale } from '../../app/(app)/locale/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from './LocaleProvider.tsx';

const NAMES: Record<Locale, string> = { fa: 'فارسی', en: 'English' };

export function LanguageSwitcher() {
  const current = useLocale();
  const t = useT();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const choose = (locale: Locale) =>
    startTransition(async () => {
      if ((await settled(chooseLocale(locale))).ok) router.refresh();
    });
  return (
    <div role="group" aria-label={t('locale.label')} className="flex gap-1">
      {LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          lang={locale}
          aria-pressed={locale === current}
          disabled={pending}
          onClick={() => choose(locale)}
          className="rounded-control px-2 py-1 text-sm text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:outline-focus aria-pressed:bg-subtle aria-pressed:font-semibold"
        >
          {NAMES[locale]}
        </button>
      ))}
    </div>
  );
}
