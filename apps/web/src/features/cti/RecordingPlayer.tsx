'use client';
// Call recording player (T-571). «پخش ضبط تماس» loads the file once through the BFF route, which
// spends one audited one-time link, and plays it from memory: an <audio> pointed at the route would
// ask again on every seek. «دانلود ضبط» shows only with cti.recording.download (the API checks it
// again). A recording that did not load says why.
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useEffect, useState } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { recordingHref, recordingProblem } from './recording-model.ts';

type State =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; key: MessageKey };

/** Loads the recording into an object URL, released when the player goes away. */
function useRecording(id: string) {
  const [state, setState] = useState<State>({ status: 'idle' });
  const url = state.status === 'ready' ? state.url : null;
  useEffect(() => (url ? () => URL.revokeObjectURL(url) : undefined), [url]);
  const load = async () => {
    setState({ status: 'loading' });
    const response = await fetch(recordingHref(id)).catch(() => null);
    if (!response?.ok) {
      setState({ status: 'error', key: recordingProblem(response?.status ?? 0) });
      return;
    }
    setState({ status: 'ready', url: URL.createObjectURL(await response.blob()) });
  };
  return {
    state,
    load: () => void load().catch(() => setState({ status: 'error', key: 'callRecording.failed' })),
  };
}

export function RecordingPlayer({ id, canDownload }: { id: string; canDownload: boolean }) {
  const t = useT();
  const { state, load } = useRecording(id);
  return (
    <div className="flex flex-col items-start gap-2">
      {state.status === 'ready' ? (
        <audio controls autoPlay src={state.url} aria-label={t('callRecording.title')} />
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={state.status === 'loading'}
          onClick={load}
        >
          {t(state.status === 'loading' ? 'callRecording.loading' : 'callRecording.play')}
        </Button>
      )}
      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-danger-600">
          {t(state.key)}
        </p>
      ) : null}
      {canDownload ? (
        <a href={recordingHref(id, true)} className="text-sm text-brand-700 underline">
          {t('callRecording.download')}
        </a>
      ) : null}
    </div>
  );
}
