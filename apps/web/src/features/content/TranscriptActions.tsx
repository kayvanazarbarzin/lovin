'use client';
// What can be done with a transcript (T-518, CNT-011): download it as SRT or WebVTT, burn it into
// the video (a media job; the WebM lands in the asset library), have the AI gateway translate it (a
// new transcript) or rewrite it (a new version). All of these wait for a person's review of AI
// output; the API refuses them otherwise and its problem codes are shown here.
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  burnInTranscript,
  rewriteTranscript,
  translateTranscript,
} from '../../app/(app)/content/transcripts/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { LANGUAGES, type Language, type Transcript } from './transcript-model.ts';

export const TRANSCRIPT_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'transcript.problem.conflict',
  TRANSCRIPT_NOT_REVIEWED: 'transcript.problem.notReviewed',
  AI_NOT_CONFIGURED: 'transcript.problem.aiOff',
  AI_PROMPT_NOT_ACTIVE: 'transcript.problem.promptOff',
  AI_OUTPUT_INVALID: 'transcript.problem.aiFailed',
  AI_GATEWAY_FAILED: 'transcript.problem.aiFailed',
  TRANSCRIPT_TOO_LONG: 'transcript.problem.tooLong',
  SAME_LANGUAGE: 'transcript.problem.sameLanguage',
  LANGUAGE_NOT_SUPPORTED: 'transcript.problem.language',
  MEDIA_NOT_VIDEO: 'transcript.problem.notVideo',
  MEDIA_TOO_LARGE: 'transcript.problem.media',
  MEDIA_TOO_LONG: 'transcript.problem.media',
  VALIDATION_FAILED: 'transcript.problem.validation',
};

function useActions(transcript: Transcript) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async <T,>(work: () => Promise<Outcome<T>>, done: (value: T) => void) => {
    setBusy(true);
    setNotice(t('transcript.working'));
    const outcome = await settled(work());
    setBusy(false);
    if (!outcome.ok) return setNotice(t(problemKey(TRANSCRIPT_PROBLEMS, outcome)));
    done(outcome.value);
  };
  return {
    busy,
    notice,
    burnIn: () =>
      run(
        () => burnInTranscript(transcript.id),
        () => setNotice(t('transcript.burnQueued')),
      ),
    translate: (language: Language) =>
      run(
        () => translateTranscript(transcript.id, language),
        (made) => router.push(`/content/transcripts/${made.id}`),
      ),
    rewrite: () =>
      run(
        () => rewriteTranscript(transcript.id, transcript.version),
        () => {
          setNotice('');
          router.refresh();
        },
      ),
  };
}

function EditActions(props: { transcript: Transcript; actions: ReturnType<typeof useActions> }) {
  const t = useT();
  const { transcript, actions } = props;
  const others = LANGUAGES.filter((language) => language !== transcript.language);
  const [language, setLanguage] = useState<Language>(others[0] ?? 'en');
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Button variant="secondary" disabled={actions.busy} onClick={() => void actions.burnIn()}>
        {t('transcript.burnIn')}
      </Button>
      <SelectField
        label={t('transcript.targetLanguage')}
        value={language}
        options={others.map((value) => ({ value, label: t(`transcript.language.${value}`) }))}
        onChange={(value) => setLanguage(value as Language)}
      />
      <Button
        variant="secondary"
        disabled={actions.busy}
        onClick={() => void actions.translate(language)}
      >
        {t('transcript.translate')}
      </Button>
      {transcript.language === 'fa' ? (
        <Button variant="secondary" disabled={actions.busy} onClick={() => void actions.rewrite()}>
          {t('transcript.rewrite')}
        </Button>
      ) : null}
    </div>
  );
}

export function TranscriptActions(props: { transcript: Transcript; canEdit: boolean }) {
  const t = useT();
  const { transcript } = props;
  const actions = useActions(transcript);
  if (!transcript.reviewed) return null;
  const download = `/content/transcripts/${transcript.id}/subtitles?format=`;
  return (
    <section aria-label={t('transcript.actions')} className="flex flex-col gap-3">
      <h2>{t('transcript.actions')}</h2>
      <div className="flex flex-wrap gap-4">
        <a className="underline" href={`${download}srt`} download>
          {t('transcript.downloadSrt')}
        </a>
        <a className="underline" href={`${download}vtt`} download>
          {t('transcript.downloadVtt')}
        </a>
      </div>
      {props.canEdit ? <EditActions transcript={transcript} actions={actions} /> : null}
      <p role="status" aria-live="polite">
        {actions.notice}
      </p>
    </section>
  );
}
