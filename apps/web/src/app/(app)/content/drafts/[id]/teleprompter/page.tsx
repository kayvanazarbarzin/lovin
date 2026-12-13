// Teleprompter of a draft (T-518, CNT-011): the current version's text in large scrolling type for
// reading a video script to camera. A draft outside the caller's scope is "not found".
import { notFound } from 'next/navigation';
import type { DraftDetail } from '../../../../../../features/content/draft-model.ts';
import { Teleprompter } from '../../../../../../features/content/Teleprompter.tsx';
import { scriptLines } from '../../../../../../features/content/teleprompter-model.ts';
import { Forbidden } from '../../../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export default async function TeleprompterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/content/drafts/${id}/teleprompter`);
  const response = await apiFetch(session, `/drafts/${id}`);
  if (response.status === 403) return <Forbidden title="teleprompter.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`draft: ${response.status}`);
  const draft = (await response.json()) as DraftDetail;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('teleprompter.title')}</h1>
      <p dir="auto">{draft.title}</p>
      <a className="text-sm underline" href={`/content/drafts/${id}`}>
        {t('teleprompter.back')}
      </a>
      <Teleprompter lines={scriptLines(draft.blocks)} />
    </main>
  );
}
