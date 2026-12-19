'use client';
// New in-app notifications of the caller, live from the browser's shared feed (T-570).
import { useEffect, useRef } from 'react';
import type { Notification } from './model.ts';
import { subscribeNotifications } from './notification-feed.ts';

export function useNotificationStream(
  onNotification: (item: Notification) => void,
  enabled = true,
) {
  const handler = useRef(onNotification);
  useEffect(() => {
    handler.current = onNotification;
  });
  useEffect(() => {
    if (!enabled) return;
    return subscribeNotifications((item) => handler.current(item));
  }, [enabled]);
}
