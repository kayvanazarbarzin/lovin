// Review of one call transcript (T-522, CTI-008): when and where the call was, its AI analysis with
// the complaint suggestion (T-523, when `feature.cti.call_analysis` is on), then its redacted text
// to correct. Every opening is audited by the API (cti.transcript.read, cti.call_analysis.read). A
// transcript outside the caller's scope, gone with its recording, or with
// `feature.cti.transcription` off is "not found", as the API answers. The call's recording plays
// above the text (T-571; the page already needs cti.recording.view, download needs its own grant).
import { formatDate } from '@lavin/i18n';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CallAnalysisPanel } from '../../../../../features/cti/CallAnalysisPanel.tsx';
import { CallTranscriptReview } from '../../../../../features/cti/CallTranscriptReview.tsx';
import { RecordingPlayer } from '../../../../../features/cti/RecordingPlayer.tsx';
import type { CallAnalysis } from '../../../../../features/cti/call-analysis-model.ts';
import type { CallTranscript } from '../../../../../features/cti/call-transcript-model.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
type Session = Awaited<ReturnType<typeof requireSession>>;

/** The call's analysis; none when the flag is off (404), not allowed or not queued yet. */
async function analysisOf(session: Session, callId: string) {
  const response = await apiFetch(session, `/cti/call-analyses?call_id=${callId}`);
  if (!response.ok) return null;
  return ((await response.json()) as { items: CallAnalysis[] }).items[0] ?? null;
}

async function RecordingSection({ id }: { id: string }) {
  const [t, me] = await Promise.all([getT(), loadMe()]);
  const canDownload = allows(me?.permissions ?? {}, 'cti.recording.download');
  return (
    <section aria-labelledby="call-recording" className="flex flex-col gap-2">
      <h2 id="call-recording" className="text-lg font-semibold">
        {t('callRecording.title')}
      </h2>
      <RecordingPlayer id={id} canDownload={canDownload} />
    </section>
  );
}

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
  const analysis = await analysisOf(session, transcript.call_id);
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
      {analysis ? <CallAnalysisPanel analysis={analysis} /> : null}
      <RecordingSection id={transcript.recording_id} />
      <CallTranscriptReview transcript={transcript} />
    </main>
  );
}
