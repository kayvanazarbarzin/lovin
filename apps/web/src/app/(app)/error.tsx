'use client';
// A signed-in page that failed while it was drawn: says so and offers a second try (T-607), which
// loads the page again, as in `app/error.tsx` (T-623).
import { Button } from '@lavin/ui';
import { useT } from '../../features/shell/LocaleProvider.tsx';

export default function PageError() {
  const t = useT();
  return (
    <main className="flex flex-col items-start gap-4 p-6">
      <h1>{t('pageError.title')}</h1>
      <p role="alert">{t('pageError.text')}</p>
      <Button onClick={() => location.reload()}>{t('pageError.retry')}</Button>
    </main>
  );
}
