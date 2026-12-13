// App shell for signed-in pages: header with language switcher, sign-out and permission-aware
// navigation, in the user's language (T-342). There is no global search box until search exists
// (no placeholder UI).
import { Button } from '@lavin/ui';
import type { ReactNode } from 'react';
import { frameSourcePolicy } from '../../features/plugins/model.ts';
import { loadPluginUi } from '../../features/plugins/slots.ts';
import { LanguageSwitcher } from '../../features/shell/LanguageSwitcher.tsx';
import { Navigation } from '../../features/shell/Navigation.tsx';
import { getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { visibleNavigation } from '../../lib/navigation.ts';
import { currentSession } from '../../lib/session.ts';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  // Without a session the page itself redirects to the login.
  if (!session) return children;
  const [me, t, plugins] = await Promise.all([loadMe(), getT(), loadPluginUi()]);
  const pluginLinks = plugins.nav.map((entry) => ({
    href: `/plugins/${entry.plugin_id}`,
    name: entry.name,
  }));
  return (
    <div className="flex min-h-screen flex-col">
      {/* Plugin frames (T-547) only from this tenant's enabled plugin origins; React hoists it. */}
      <meta httpEquiv="Content-Security-Policy" content={frameSourcePolicy(plugins.origins)} />
      <header className="flex items-center justify-between gap-4 border-b border-line bg-surface px-6 py-3">
        <a href="/" className="text-lg font-semibold text-ink">
          {t('app.title')}
        </a>
        <div className="flex items-center gap-3">
          <LanguageSwitcher />
          {me?.display_name ? <span className="text-sm text-muted">{me.display_name}</span> : null}
          <form method="post" action="/auth/logout">
            <input type="hidden" name="csrf" value={session.csrf} />
            <Button type="submit" variant="secondary" size="sm">
              {t('auth.signOut')}
            </Button>
          </form>
        </div>
      </header>
      <div className="flex flex-1">
        <aside className="w-56 shrink-0 border-e border-line bg-surface">
          <Navigation items={visibleNavigation(me?.permissions ?? {})} plugins={pluginLinks} />
        </aside>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
