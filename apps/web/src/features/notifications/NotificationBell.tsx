'use client';
// Header bell (T-568, live since T-570): the caller's unread in-app notifications, counted on the
// server at each page load, linking to the notifications page. On every page it follows the
// browser's shared notification feed and reads the count again after each arrival, so the count
// stays exact across tabs and replays. A caller without a profile gets no feed (the API would refuse
// and audit it). The layout remounts it (by key) with a fresh count after a notification is read.
import { formatNumber } from '@lavin/i18n';
import { useRef, useState } from 'react';
import { countUnread } from '../../app/(app)/notifications/actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { badgeText } from './model.ts';
import { useNotificationStream } from './useNotificationStream.ts';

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

/** The unread count, read again after each live notification; one read at a time, plus one more. */
function useLiveCount(initial: number, live: boolean) {
  const [count, setCount] = useState(initial);
  const reading = useRef({ busy: false, again: false });
  useNotificationStream(() => {
    const state = reading.current;
    if (state.busy) {
      state.again = true;
      return;
    }
    state.busy = true;
    const read = async () => {
      do {
        state.again = false;
        const value = await answerOr(countUnread(), () => null);
        if (value !== null) setCount(value);
      } while (state.again);
    };
    void read().finally(() => {
      state.busy = false;
    });
  }, live);
  return count;
}

export function NotificationBell({ unread, live }: { unread: number; live: boolean }) {
  const t = useT();
  const locale = useLocale();
  const count = useLiveCount(unread, live);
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
