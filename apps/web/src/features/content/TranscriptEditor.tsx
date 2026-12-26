'use client';
// Transcript editor (T-518, CNT-011): the segments of a transcript's current version as rows of
// start, end and text in the language's direction; saving makes a new version (If-Match — a page
// that went stale is told to reload). AI output is marked unreviewed: it is exported and burned in
// only after a person saves it. Without upload permission the segments are read only.
import type { MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { saveTranscript } from '../../app/(app)/content/transcripts/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { useUnsavedWarning } from '../shell/useUnsaved.ts';
import { TextArea } from './TextArea.tsx';
import { TRANSCRIPT_PROBLEMS, TranscriptActions } from './TranscriptActions.tsx';
import {
  appendSegment,
  clock,
  directionOf,
  savedSegments,
  segmentsValid,
  type Segment,
  type Transcript,
} from './transcript-model.ts';

interface RowProps {
  segment: Segment;
  index: number;
  dir: 'rtl' | 'ltr';
  onChange: (next: Segment) => void;
  onRemove: () => void;
}

function SegmentRow({ segment, index, dir, onChange, onRemove }: RowProps) {
  const t = useT();
  const number = index + 1;
  const time = (field: 'start' | 'end') => (
    <Input
      type="number"
      min={0}
      step={0.01}
      dir="ltr"
      label={t(`transcript.${field}`, { number })}
      value={segment[field]}
      onChange={(event) => onChange({ ...segment, [field]: Number(event.target.value) })}
    />
  );
  return (
    <li
      data-testid="transcript-segment"
      className="grid items-end gap-3 border-t border-line py-3 sm:grid-cols-[8rem_8rem_1fr_auto]"
    >
      {time('start')}
      {time('end')}
      <TextArea
        label={t('transcript.text', { number })}
        value={segment.text}
        maxLength={1000}
        rows={2}
        dir={dir}
        onChange={(text) => onChange({ ...segment, text })}
      />
      <Button variant="secondary" onClick={onRemove}>
        {t('transcript.remove', { number })}
      </Button>
    </li>
  );
}

function ReadOnlySegments(props: { segments: Segment[]; dir: 'rtl' | 'ltr' }) {
  return (
    <ol className="flex flex-col">
      {props.segments.map((segment, index) => (
        <li key={index} className="flex gap-4 border-t border-line py-2">
          <span dir="ltr" className="shrink-0 font-mono text-sm text-muted">
            {clock(segment.start)} – {clock(segment.end)}
          </span>
          <span dir={props.dir}>{segment.text}</span>
        </li>
      ))}
    </ol>
  );
}

export interface SegmentsFormProps {
  segments: Segment[];
  /** The transcript's version, sent as If-Match. */
  version: number;
  dir: 'rtl' | 'ltr';
  save: (input: {
    version: number;
    segments: Segment[];
  }) => Promise<Outcome<{ current_version: number }>>;
  problems: Readonly<Record<string, MessageKey>>;
}

function useSegments(props: SegmentsFormProps) {
  const t = useT();
  const router = useRouter();
  const [segments, setSegments] = useState(props.segments);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [shown, setShown] = useState(props.version);
  useUnsavedWarning(JSON.stringify(segments) !== JSON.stringify(props.segments));
  if (shown !== props.version) {
    // The saved version came back (router.refresh): show its redacted text and keep the notice,
    // which a remount would wipe before a screen reader announces it.
    setShown(props.version);
    setSegments(props.segments);
  }
  const save = async () => {
    setBusy(true);
    setNotice('');
    const outcome = await settled(
      props.save({
        version: props.version,
        segments: savedSegments(segments),
      }),
    );
    setBusy(false);
    if (!outcome.ok) return setNotice(t(problemKey(props.problems, outcome)));
    setNotice(t('transcript.saved', { version: outcome.value.current_version }));
    router.refresh();
  };
  const change = (index: number, next: Segment) =>
    setSegments(segments.map((item, at) => (at === index ? next : item)));
  const remove = (index: number) => setSegments(segments.filter((_, at) => at !== index));
  return { segments, setSegments, busy, notice, save, change, remove };
}

/** Rows of start, end and text; saving sends a new version through `save` (T-518, T-522). */
export function SegmentsForm(props: SegmentsFormProps) {
  const t = useT();
  const form = useSegments(props);
  return (
    <form
      aria-label={t('transcript.form')}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save();
      }}
    >
      <ol className="flex flex-col">
        {form.segments.map((segment, index) => (
          <SegmentRow
            key={index}
            {...{ segment, index, dir: props.dir }}
            onChange={(next) => form.change(index, next)}
            onRemove={() => form.remove(index)}
          />
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => form.setSegments(appendSegment(form.segments))}>
          {t('transcript.add')}
        </Button>
        <Button type="submit" disabled={form.busy || !segmentsValid(form.segments)}>
          {t('transcript.save')}
        </Button>
      </div>
      <p role="status" aria-live="polite">
        {form.notice}
      </p>
    </form>
  );
}

export function TranscriptEditor(props: { transcript: Transcript; canEdit: boolean }) {
  const t = useT();
  const { transcript } = props;
  const dir = directionOf(transcript.language);
  return (
    <div className="flex flex-col gap-4">
      {transcript.reviewed ? null : (
        <p role="note" className="rounded-control border border-danger-600 bg-surface p-3">
          {t('transcript.unreviewed')}
        </p>
      )}
      {props.canEdit ? (
        <SegmentsForm
          segments={transcript.segments}
          version={transcript.version}
          dir={dir}
          save={(input) => saveTranscript(transcript.id, input)}
          problems={TRANSCRIPT_PROBLEMS}
        />
      ) : (
        <ReadOnlySegments segments={transcript.segments} dir={dir} />
      )}
      <TranscriptActions transcript={transcript} canEdit={props.canEdit} />
    </div>
  );
}
