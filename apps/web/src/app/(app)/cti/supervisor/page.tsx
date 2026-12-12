// Supervisor page (T-520 queue status, T-521 monitor; behind `feature.cti.monitor`): the team's
// live calls the caller may monitor and, for supervisors with queue access, each queue's status.
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { SupervisorView } from '../../../../features/cti/SupervisorView.tsx';
import type { ActiveCall, CallQueue } from '../../../../features/cti/supervisor-model.ts';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function SupervisorPage() {
  const t = await getT();
  const session = await requireSession('/cti/supervisor');
  const [calls, queues] = await Promise.all([
    apiFetch(session, '/cti/calls/active'),
    apiFetch(session, '/cti/queues'),
  ]);
  if (calls.status === 403) return <Forbidden title="cti.supervisor.title" />;
  if (calls.status === 404) {
    return (
      <main className="p-6">
        <h1 className="text-xl font-semibold">{t('cti.supervisor.title')}</h1>
        <p>{t('cti.supervisor.off')}</p>
      </main>
    );
  }
  if (!calls.ok) throw new Error(`active calls: ${calls.status}`);
  const callList = ((await calls.json()) as { items: ActiveCall[] }).items;
  const queueList = queues.ok ? ((await queues.json()) as { items: CallQueue[] }).items : null;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('cti.supervisor.title')}</h1>
      <p className="text-sm">{t('cti.supervisor.intro')}</p>
      <SupervisorView calls={callList} queues={queueList} />
    </main>
  );
}
