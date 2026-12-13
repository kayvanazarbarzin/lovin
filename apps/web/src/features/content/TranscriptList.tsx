'use client';
// Transcripts of one video or audio asset (T-518, CNT-011): language, where the current version
// came from (speech to text, a person, AI) and whether a person reviewed it, each linked to its
// editor; uploaders can queue speech to text of the asset (the transcript appears when the media
// worker and the STT service are done).
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import Link from 'next/link';
import { useState } from 'react';
import { generateTranscript } from '../../app/(app)/content/transcripts/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { TRANSCRIPT_PROBLEMS } from './TranscriptActions.tsx';
import type { TranscriptSummary } from './transcript-model.ts';

const HEADINGS = [
  'transcript.language',
  'transcript.origin',
  'transcript.segments',
  'transcript.updated',
] as const;

function Row({ item }: { item: TranscriptSummary }) {
  const t = useT();
  const locale = useLocale();
  const language = item.language as 'fa' | 'en' | 'ar' | 'tr';
  const updated = formatDate(new Date(item.updated_at), { locale, withTime: true });
  return (
    <tr className="border-t border-line">
      <td className="p-2">
        <Link className="underline" href={`/content/transcripts/${item.id}`}>
          {t(`transcript.language.${language}`)}
        </Link>
      </td>
      <td className="p-2">
        {t(`transcript.origin.${item.origin}`)}
        {item.reviewed ? '' : ` — ${t('transcript.notReviewed')}`}
      </td>
      <td className="p-2">{item.segment_count.toLocaleString(locale)}</td>
      <td className="p-2">{updated}</td>
    </tr>
  );
}

function Table(props: { transcripts: TranscriptSummary[] }) {
  const t = useT();
  if (props.transcripts.length === 0) return <p>{t('transcript.empty')}</p>;
  return (
    <table className="w-full text-start text-sm">
      <caption className="sr-only">{t('transcript.listCaption')}</caption>
      <thead>
        <tr>
          {HEADINGS.map((key) => (
            <th key={key} scope="col" className="p-2 text-start font-semibold">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.transcripts.map((item) => (
          <Row key={item.id} item={item} />
        ))}
      </tbody>
    </table>
  );
}

export function TranscriptList(props: {
  assetId: string;
  transcripts: TranscriptSummary[];
  canGenerate: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const generate = async () => {
    setBusy(true);
    const outcome = await generateTranscript(props.assetId);
    setBusy(false);
    setNotice(outcome.ok ? t('transcript.queued') : t(problemKey(TRANSCRIPT_PROBLEMS, outcome)));
  };
  return (
    <div className="flex flex-col gap-4">
      {props.canGenerate ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={busy} onClick={() => void generate()}>
            {t('transcript.generate')}
          </Button>
          <p role="status" aria-live="polite">
            {notice}
          </p>
        </div>
      ) : null}
      <Table transcripts={props.transcripts} />
    </div>
  );
}
