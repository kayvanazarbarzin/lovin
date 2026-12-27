'use client';
// A page outside the signed-in shell that failed, or the shell itself (T-623). Visitors see it too,
// so it names no administrator. The new try loads the page again: Next's `reset` only draws again
// what the server sent before, which is the same failure.
import { Button } from '@lavin/ui';
import { useT } from '../features/shell/LocaleProvider.tsx';

export default function PageError() {
  const t = useT();
  return (
    <main className="mx-auto flex max-w-2xl flex-col items-start gap-4 p-6">
      <title>{t('pageError.title')}</title>
      <h1>{t('pageError.title')}</h1>
      <p role="alert">{t('pageError.later')}</p>
      <Button onClick={() => location.reload()}>{t('pageError.retry')}</Button>
    </main>
  );
}
