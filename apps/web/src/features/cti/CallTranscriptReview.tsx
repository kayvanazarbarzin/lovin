'use client';
// Review of one call transcript (T-522, CTI-008): the redacted segments in a form; saving makes a
// new version that the API redacts again and marks reviewed. Text still being transcribed, or that
// failed, has nothing to correct yet.
import type { MessageKey } from '@lavin/i18n';
import { saveCallTranscript } from '../../app/(app)/cti/transcripts/actions.ts';
import { SegmentsForm } from '../content/TranscriptEditor.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { reviewable, type CallTranscript } from './call-transcript-model.ts';

const PROBLEMS: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'transcript.problem.conflict',
  TRANSCRIPT_NOT_READY: 'callTranscript.problem.notReady',
  VALIDATION_FAILED: 'transcript.problem.validation',
};

export function CallTranscriptReview({ transcript }: { transcript: CallTranscript }) {
  const t = useT();
  if (!reviewable(transcript.status)) {
    const key = transcript.status === 'failed' ? 'callTranscript.failed' : 'callTranscript.waiting';
    return <p role="note">{t(key, { error: transcript.error ?? '' })}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <p role="note" className="rounded-control border border-line bg-surface p-3">
        {t('callTranscript.redactionNote', { count: transcript.redactions })}
      </p>
      <SegmentsForm
        segments={transcript.segments}
        version={transcript.version}
        dir="rtl"
        save={(input) => saveCallTranscript(transcript.id, input)}
        problems={PROBLEMS}
      />
    </div>
  );
}
