'use client';
// One plugin page in a slot (T-547, ADR-012 §2). The frame is sandboxed without allow-same-origin:
// its page has an opaque origin, so it reaches neither Lavin's DOM nor its cookies or storage, and
// its messages arrive with origin "null". Lavin answers only a ready message whose source is this
// frame's own window, on the MessagePort that message carries: the context token goes to the
// document that asked and nowhere else, never in a URL.
import { direction } from '@lavin/i18n';
import { useEffect, useRef } from 'react';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { PluginFrameView, RecordType } from './model.ts';

interface Props {
  frame: PluginFrameView;
  slot: string;
  record: { type: RecordType; id: string } | null;
  size?: 'panel' | 'page';
}

const isReady = (data: unknown) =>
  typeof data === 'object' &&
  data !== null &&
  (data as { type?: unknown }).type === 'lavin.plugin.ready';

export function PluginFrame({ frame, slot, record, size = 'panel' }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const locale = useLocale();
  const t = useT();
  const recordType = record?.type;
  const recordId = record?.id;
  useEffect(() => {
    const answer = (event: MessageEvent) => {
      const port = event.ports[0];
      const own = event.source !== null && event.source === ref.current?.contentWindow;
      if (!own || !port || !isReady(event.data)) return;
      const context = {
        type: 'lavin.plugin.context',
        token: frame.token,
        slot,
        record: recordType && recordId ? { type: recordType, id: recordId } : null,
        locale,
        dir: direction(locale),
      };
      port.postMessage(context);
    };
    window.addEventListener('message', answer);
    return () => window.removeEventListener('message', answer);
  }, [frame.token, slot, recordType, recordId, locale]);
  return (
    <iframe
      ref={ref}
      src={frame.src}
      title={t('plugins.frameTitle', { name: frame.name })}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      loading="lazy"
      className={`w-full rounded-control border border-line bg-surface ${size === 'page' ? 'h-[70vh]' : 'h-80'}`}
    />
  );
}
