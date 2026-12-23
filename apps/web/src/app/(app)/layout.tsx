// App shell for signed-in pages: header with the notification bell (T-568, live since T-570), language switcher,
// sign-out and permission-aware navigation, in the user's language (T-342). There is no global search box until search exists
// (no placeholder UI).
import type { Translate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import type { ReactNode } from 'react';
import { loadUnreadCount } from '../../features/notifications/load.ts';
import { NotificationBell } from '../../features/notifications/NotificationBell.tsx';
import { frameSourcePolicy } from '../../features/plugins/model.ts';
import { loadPluginUi } from '../../features/plugins/slots.ts';
import { LanguageSwitcher } from '../../features/shell/LanguageSwitcher.tsx';
import { Navigation } from '../../features/shell/Navigation.tsx';
import { Sidebar } from '../../features/shell/Sidebar.tsx';
import { getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { visibleNavigation } from '../../lib/navigation.ts';
import { currentSession } from '../../lib/session.ts';

interface HeaderProps {
  unread: number;
  /** The caller has a profile, so the bell may follow the live feed. */
  live: boolean;
  name: string | undefined;
  csrf: string;
  t: Translate;
}

/** The first stop of the Tab key: past the header and the menu, straight to the page. */
function SkipLink({ t }: { t: Translate }) {
  return (
    <a
      href="#content"
      className="sr-only z-50 rounded-control bg-surface p-3 text-brand-700 underline focus:not-sr-only focus:absolute focus:start-4 focus:top-2"
    >
      {t('nav.skip')}
    </a>
  );
}

function Header(props: HeaderProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-3 md:px-6">
      <a href="/" translate="no" className="text-lg font-bold text-brand-700">
        {props.t('app.title')}
      </a>
      <HeaderTools {...props} />
    </header>
  );
}

/** Bell, language, the user's name and sign-out. */
function HeaderTools(props: HeaderProps) {
  const { unread, live, name, csrf, t } = props;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-3">
      {/* Remounted with a fresh count when the server's count changes (marked read). */}
      <NotificationBell key={unread} unread={unread} live={live} />
      <LanguageSwitcher />
      {name ? <bdi className="max-w-48 truncate text-sm text-muted">{name}</bdi> : null}
      <form method="post" action="/auth/logout">
        <input type="hidden" name="csrf" value={csrf} />
        <Button type="submit" variant="secondary" size="sm">
          {t('auth.signOut')}
        </Button>
      </form>
    </div>
  );
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  // Without a session the page itself redirects to the login.
  if (!session) return children;
  const [me, t, plugins, unread] = await Promise.all([
    loadMe(),
    getT(),
    loadPluginUi(),
    loadUnreadCount(),
  ]);
  const pluginLinks = plugins.nav.map((entry) => ({
    href: `/plugins/${entry.plugin_id}`,
    name: entry.name,
  }));
  return (
    <div className="flex min-h-screen flex-col">
      {/* Plugin frames (T-547) only from this tenant's enabled plugin origins; React hoists it. */}
      <meta httpEquiv="Content-Security-Policy" content={frameSourcePolicy(plugins.origins)} />
      <SkipLink t={t} />
      <Header
        unread={unread}
        live={Boolean(me?.id)}
        name={me?.display_name}
        csrf={session.csrf}
        t={t}
      />
      <div className="flex flex-1 flex-col md:flex-row">
        <Sidebar>
          <Navigation items={visibleNavigation(me?.permissions ?? {})} plugins={pluginLinks} />
        </Sidebar>
        <div id="content" tabIndex={-1} className="min-w-0 flex-1 focus:outline-none">
          {children}
        </div>
      </div>
    </div>
  );
}
