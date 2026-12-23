// Any address without a page, and every record the API does not find or does not show (T-607).
import { getT } from '../lib/locale.ts';

export default async function NotFound() {
  const t = await getT();
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <h1>{t('pageNotFound.title')}</h1>
      <p>{t('pageNotFound.text')}</p>
      <p>
        <a href="/" className="text-brand-700 underline">
          {t('pageNotFound.home')}
        </a>
      </p>
    </main>
  );
}
