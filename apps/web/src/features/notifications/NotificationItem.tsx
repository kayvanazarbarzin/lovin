'use client';
// One notification: subject, text and time; an unread one is marked and can be marked read; one
// about a page opens it (and is marked read on the way).
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { markNotificationRead, openNotification } from '../../app/(app)/notifications/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { targetOf, type Notification } from './model.ts';

function ItemActions({ item }: { item: Notification }) {
  const t = useT();
  const open = { id: item.id, template: item.template, params: item.params };
  return (
    <div className="flex gap-2">
      {targetOf(item) ? (
        <form action={openNotification.bind(null, open)}>
          <Button type="submit" size="sm">
            {t('notifications.open')}
          </Button>
        </form>
      ) : null}
      {item.read_at === null ? (
        <form action={markNotificationRead.bind(null, item.id)}>
          <Button type="submit" size="sm" variant="secondary">
            {t('notifications.markRead')}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function NotificationItem({ item }: { item: Notification }) {
  const t = useT();
  const locale = useLocale();
  const unread = item.read_at === null;
  const frame = unread ? 'border-brand-600 bg-surface' : 'border-line';
  return (
    <li className={`flex flex-col gap-2 rounded-card border p-4 ${frame}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">
          {unread ? (
            <span className="me-2 text-sm text-brand-700">{t('notifications.unread')}</span>
          ) : null}
          <bdi>{item.subject}</bdi>
        </h2>
        <time dateTime={item.created_at} className="text-sm text-muted">
          {formatDate(new Date(item.created_at), { locale, withTime: true })}
        </time>
      </div>
      <p>
        <bdi>{item.text}</bdi>
      </p>
      <ItemActions item={item} />
    </li>
  );
}
