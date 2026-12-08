import { getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { requireSession } from '../../lib/session.ts';

// Per-user page: never prerendered or cached.
export const dynamic = 'force-dynamic';

export default async function Home() {
  await requireSession('/');
  // An unreachable API shows the error line instead of failing the whole page.
  const [me, t] = await Promise.all([loadMe(), getT()]);
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-8">
      <h1 className="text-xl font-semibold">{t('home.title')}</h1>
      {me ? (
        <section className="rounded-control border border-line bg-surface p-6">
          <p className="text-lg">{t('home.greeting', { name: me.display_name ?? '' })}</p>
          <p className="mt-2 text-sm text-muted">
            {t('home.permissions', { count: Object.keys(me.permissions).length })}
          </p>
        </section>
      ) : (
        <p role="alert" className="text-danger-600">
          {t('common.error')}
        </p>
      )}
    </main>
  );
}
