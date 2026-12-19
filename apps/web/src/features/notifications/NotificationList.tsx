'use client';
// The caller's notifications, newest first: the server's page plus those that arrive live. A live
// one the server's page already holds (e.g. after it was marked read) shows the server's copy.
// The live ones come from the browser's shared feed (T-570), which the header bell follows too.
import { useRef, useState } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Filter, Notification } from './model.ts';
import { NotificationItem } from './NotificationItem.tsx';
import { useNotificationStream } from './useNotificationStream.ts';

export function NotificationList({ initial, filter }: { initial: Notification[]; filter: Filter }) {
  const t = useT();
  const [live, setLive] = useState<Notification[]>([]);
  const seen = useRef(new Set<string>());
  const known = new Set(initial.map((item) => item.id));
  // The stream also replays the second before it opened: one the server's page holds is counted.
  useNotificationStream((item) => {
    if (seen.current.has(item.id) || known.has(item.id)) return;
    seen.current.add(item.id);
    setLive((items) => [item, ...items]);
  });
  const items = [...live.filter((item) => !known.has(item.id)), ...initial];
  if (items.length === 0)
    return <p>{t(filter === 'unread' ? 'notifications.emptyUnread' : 'notifications.empty')}</p>;
  return (
    <ul aria-label={t('notifications.list')} aria-live="polite" className="flex flex-col gap-3">
      {items.map((item) => (
        <NotificationItem key={item.id} item={item} />
      ))}
    </ul>
  );
}
