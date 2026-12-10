// Labelling queue of a run (T-410): the API serves it only with `eval.suite.edit` in the suite's
// scope (it carries the answers); others get the forbidden page or not found.
import { notFound } from 'next/navigation';
import type { LabelQueue } from '../../../../../../features/eval/eval-model.ts';
import { LabelQueueView } from '../../../../../../features/eval/LabelQueueView.tsx';
import { Forbidden } from '../../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../../lib/api-call.ts';
import { getT } from '../../../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function LabelsPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/eval/runs/${id}/labels`);
  const response = await apiFetch(session, `/eval/runs/${id}/items`);
  if (response.status === 403) return <Forbidden title="eval.label.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`eval labels: ${response.status}`);
  const queue = (await response.json()) as LabelQueue;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('eval.label.title')}</h1>
      <a href={`/eval/runs/${id}`} className="text-sm underline">
        {t('eval.label.backToRun')}
      </a>
      <LabelQueueView runId={id} queue={queue} />
    </main>
  );
}
