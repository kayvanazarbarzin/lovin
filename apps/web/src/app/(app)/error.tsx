'use client';
// A signed-in page that failed while it was drawn: says so and offers a second try (T-607).
import { Button } from '@lavin/ui';
import { useT } from '../../features/shell/LocaleProvider.tsx';

export default function PageError({ reset }: { reset: () => void }) {
  const t = useT();
  return (
    <main className="flex flex-col items-start gap-4 p-6">
      <h1>{t('pageError.title')}</h1>
      <p role="alert">{t('pageError.text')}</p>
      <Button onClick={reset}>{t('pageError.retry')}</Button>
    </main>
  );
}
