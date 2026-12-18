'use client';
// Header bell (T-568): the caller's unread in-app notifications, counted on the server at each page
// load, linking to the notifications page. It holds no stream of its own (each API stream keeps a
// database connection open, too many for one per tab); on the notifications page the list's stream
// raises it. The layout remounts it (by key) with a fresh count after a notification is read.
import { formatNumber } from '@lavin/i18n';
import { useEffect, useState } from 'react';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { badgeText, NOTIFICATION_ARRIVED } from './model.ts';

function BellIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-5"
      fill="none"
      stroke="currentColor"
    >
      <path
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0"
      />
    </svg>
  );
}

export function NotificationBell({ unread }: { unread: number }) {
  const t = useT();
  const locale = useLocale();
  const [count, setCount] = useState(unread);
  useEffect(() => {
    const raise = () => setCount((value) => value + 1);
    window.addEventListener(NOTIFICATION_ARRIVED, raise);
    return () => window.removeEventListener(NOTIFICATION_ARRIVED, raise);
  }, []);
  const label =
    count > 0
      ? t('notifications.bell.unread', { count: formatNumber(count, locale) })
      : t('notifications.title');
  return (
    <a
      href="/notifications"
      aria-label={label}
      data-testid="notification-bell"
      className="relative rounded-control p-2 text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:outline-focus"
    >
      <BellIcon />
      {count > 0 ? (
        <span
          aria-hidden="true"
          className="absolute -top-1 -end-1 min-w-5 rounded-full bg-danger-600 px-1 text-center text-xs font-semibold text-white"
        >
          {badgeText(count, locale)}
        </span>
      ) : null}
    </a>
  );
}
