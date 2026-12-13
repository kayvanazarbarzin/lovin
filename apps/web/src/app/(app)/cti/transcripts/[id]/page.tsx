// Review of one call transcript (T-522, CTI-008): when and where the call was, then its redacted
// text to correct. Every opening is audited by the API (cti.transcript.read). A transcript outside
// the caller's scope, gone with its recording, or with `feature.cti.transcription` off is "not
// found", as the API answers.
import { formatDate } from '@lavin/i18n';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CallTranscriptReview } from '../../../../../features/cti/CallTranscriptReview.tsx';
import type { CallTranscript } from '../../../../../features/cti/call-transcript-model.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export default async function CallTranscriptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/cti/transcripts/${id}`);
  const response = await apiFetch(session, `/cti/transcripts/${id}`);
  if (response.status === 403) return <Forbidden title="callTranscript.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`call transcript: ${response.status}`);
  const transcript = (await response.json()) as CallTranscript;
  const started = formatDate(new Date(transcript.call.started_at), { locale, withTime: true });
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('callTranscript.one')}</h1>
      <p className="text-sm">
        {t('callTranscript.summary', {
          started,
          queue: transcript.call.queue ?? '—',
          status: t(`callTranscript.status.${transcript.status}`),
          version: transcript.current_version,
        })}
      </p>
      <Link className="text-sm underline" href="/cti/transcripts">
        {t('callTranscript.back')}
      </Link>
      <CallTranscriptReview key={transcript.version} transcript={transcript} />
    </main>
  );
}
