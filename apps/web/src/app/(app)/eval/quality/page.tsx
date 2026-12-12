// AI quality dashboard (T-525, PRD EVL-008; behind `feature.eval.production`): drift per cohort,
// quality by cohort (last 7 days) and, for callers with tenant-wide prompt view, model tokens.
import { QualityView } from '../../../../features/eval/QualityView.tsx';
import type { Cohort, Drift, Usage } from '../../../../features/eval/quality-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function QualityPage() {
  const t = await getT();
  const session = await requireSession('/eval/quality');
  const [drift, cohorts, usage] = await Promise.all([
    apiFetch(session, '/eval/production/drift'),
    apiFetch(session, '/eval/production/cohorts'),
    apiFetch(session, '/ai/usage'),
  ]);
  if (drift.status === 403) return <Forbidden title="eval.quality.title" />;
  if (drift.status === 404) {
    return (
      <main className="p-6">
        <h1 className="text-xl font-semibold">{t('eval.quality.title')}</h1>
        <p>{t('eval.quality.off')}</p>
      </main>
    );
  }
  if (!drift.ok || !cohorts.ok) throw new Error(`quality: ${drift.status} ${cohorts.status}`);
  const usageList = usage.ok ? ((await usage.json()) as { items: Usage[] }).items : null;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('eval.quality.title')}</h1>
      <p className="text-sm">{t('eval.quality.intro')}</p>
      <QualityView
        drift={(await drift.json()) as Drift}
        cohorts={((await cohorts.json()) as { items: Cohort[] }).items}
        usage={usageList}
      />
    </main>
  );
}
