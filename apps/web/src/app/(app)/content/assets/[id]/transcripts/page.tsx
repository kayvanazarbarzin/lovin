// Transcripts of a video or audio asset (T-518, CNT-011): the list and, for uploaders, speech to
// text of the asset. An asset outside the caller's scope, or with `feature.content.transcripts`
// off, is "not found", as the API answers.
import { notFound } from 'next/navigation';
import type { Asset } from '../../../../../../features/content/asset-model.ts';
import { TranscriptList } from '../../../../../../features/content/TranscriptList.tsx';
import type { TranscriptSummary } from '../../../../../../features/content/transcript-model.ts';
import { Forbidden } from '../../../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../../../lib/locale.ts';
import { loadMe } from '../../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export default async function AssetTranscriptsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/content/assets/${id}/transcripts`);
  const [asset, list] = await Promise.all([
    apiFetch(session, `/assets/${id}`),
    apiFetch(session, `/assets/${id}/transcripts`),
  ]);
  if (asset.status === 403 || list.status === 403)
    return <Forbidden title="transcript.listTitle" />;
  if (asset.status === 404 || list.status === 404) notFound();
  if (!asset.ok || !list.ok) throw new Error(`transcripts: ${asset.status} ${list.status}`);
  const { title } = (await asset.json()) as Asset;
  const { items } = (await list.json()) as { items: TranscriptSummary[] };
  const me = await loadMe();
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('transcript.listTitle')}</h1>
      <p dir="auto">{title}</p>
      <TranscriptList
        assetId={id}
        transcripts={items}
        canGenerate={Boolean(me?.permissions['content.asset.upload'])}
      />
    </main>
  );
}
