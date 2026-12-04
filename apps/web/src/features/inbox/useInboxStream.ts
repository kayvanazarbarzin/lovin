'use client';
// Live conversation updates (SSE through the BFF relay). The API sends only conversations the
// caller may view now, each with what changed.
import { useEffect, useRef } from 'react';
import type { InboxEvent } from './inbox-model.ts';

export function useInboxStream(onEvent: (event: InboxEvent) => void) {
  const handler = useRef(onEvent);
  useEffect(() => {
    handler.current = onEvent;
  });
  useEffect(() => {
    const source = new EventSource('/inbox/stream');
    const receive = (event: MessageEvent<string>) => {
      try {
        handler.current(JSON.parse(event.data) as InboxEvent);
      } catch {
        // A malformed line carries no conversation.
      }
    };
    source.addEventListener('conversation', receive);
    return () => source.close();
  }, []);
}
