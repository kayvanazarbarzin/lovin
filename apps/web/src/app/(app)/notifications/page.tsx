// Notifications (T-568): the caller's in-app notifications, newest 50, all or unread only, with new
// ones arriving live; each can be marked read or opened at the page it is about. Below, the
// channels the caller receives notifications on.
import type { Translate } from '@lavin/i18n';
import Link from 'next/link';
import { loadNotifications, loadPreferences } from '../../../features/notifications/load.ts';
import { FILTERS, filterOf, type Filter } from '../../../features/notifications/model.ts';
import { NotificationList } from '../../../features/notifications/NotificationList.tsx';
import { PreferencesForm } from '../../../features/notifications/PreferencesForm.tsx';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { getT } from '../../../lib/locale.ts';
import { requireSession } from '../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function Filters({ filter, t }: { filter: Filter; t: Translate }) {
  return (
    <nav aria-label={t('notifications.filter.label')} className="flex gap-3 text-sm">
      {FILTERS.map((option) => (
        <Link
          key={option}
          href={option === 'all' ? '/notifications' : `/notifications?filter=${option}`}
          aria-current={option === filter ? 'page' : undefined}
          className={option === filter ? 'font-semibold underline' : 'underline'}
        >
          {t(`notifications.filter.${option}`)}
        </Link>
      ))}
    </nav>
  );
}

export default async function NotificationsPage(props: {
  searchParams: Promise<{ filter?: string }>;
}) {
  const t = await getT();
  const filter = filterOf((await props.searchParams).filter);
  const session = await requireSession('/notifications');
  const [items, preferences] = await Promise.all([
    loadNotifications(session, filter),
    loadPreferences(session),
  ]);
  if (!items || !preferences) return <Forbidden title="notifications.title" />;
  return (
    <main className="flex max-w-3xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('notifications.title')}</h1>
      <Filters filter={filter} t={t} />
      <NotificationList initial={items} filter={filter} />
      <PreferencesForm initial={preferences} />
    </main>
  );
}
