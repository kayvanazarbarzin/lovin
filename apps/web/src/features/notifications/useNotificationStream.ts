'use client';
// New in-app notifications of the caller, live (SSE through the BFF relay, event `notification`).
import { useEffect, useRef } from 'react';
import type { Notification } from './model.ts';

export function useNotificationStream(onNotification: (item: Notification) => void) {
  const handler = useRef(onNotification);
  useEffect(() => {
    handler.current = onNotification;
  });
  useEffect(() => {
    const source = new EventSource('/notifications/stream');
    const receive = (event: MessageEvent<string>) => {
      try {
        handler.current(JSON.parse(event.data) as Notification);
      } catch {
        // A malformed line carries no notification.
      }
    };
    source.addEventListener('notification', receive);
    return () => source.close();
  }, []);
}
