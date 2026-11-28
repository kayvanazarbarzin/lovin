import { t } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { apiFetch, requireSession } from '../lib/session.ts';

// Per-user page: never prerendered or cached.
export const dynamic = 'force-dynamic';

interface Me {
  display_name?: string;
  permissions: Record<string, string>;
}

export default async function Home() {
  const session = await requireSession('/');
  // An unreachable API shows the error line instead of failing the whole page.
  const response = await apiFetch(session, '/me').catch(() => null);
  const me = response?.ok ? ((await response.json()) as Me) : null;
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-8">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold">{t('app.title')}</h1>
        <form method="post" action="/auth/logout">
          <input type="hidden" name="csrf" value={session.csrf} />
          <Button type="submit" variant="secondary" size="sm">
            {t('auth.signOut')}
          </Button>
        </form>
      </header>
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
