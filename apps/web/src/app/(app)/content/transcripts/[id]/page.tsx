// Transcript editor page (T-518, CNT-011): one transcript with its segments; uploaders of the
// asset edit, translate, rewrite and burn it in. A transcript outside the caller's scope, or with
// `feature.content.transcripts` off, is "not found", as the API answers.
import { notFound } from 'next/navigation';
import { TranscriptEditor } from '../../../../../features/content/TranscriptEditor.tsx';
import type { Transcript } from '../../../../../features/content/transcript-model.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export default async function TranscriptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/content/transcripts/${id}`);
  const response = await apiFetch(session, `/transcripts/${id}`);
  if (response.status === 403) return <Forbidden title="transcript.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`transcript: ${response.status}`);
  const transcript = (await response.json()) as Transcript;
  const me = await loadMe();
  const canEdit = Boolean(me?.permissions['content.asset.upload']);
  const language = transcript.language as 'fa' | 'en' | 'ar' | 'tr';
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('transcript.title')}</h1>
      <p className="text-sm">
        {t('transcript.summary', {
          language: t(`transcript.language.${language}`),
          origin: t(`transcript.origin.${transcript.origin}`),
          version: transcript.current_version,
        })}
      </p>
      <a className="text-sm underline" href={`/content/assets/${transcript.asset_id}/transcripts`}>
        {t('transcript.back')}
      </a>
      <TranscriptEditor key={transcript.version} transcript={transcript} canEdit={canEdit} />
    </main>
  );
}
