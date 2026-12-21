// «My scheduled calls» (T-591): every call the caller booked that is still waiting, and those due in
// the last week, with the record each was booked from. The API serves only the caller's own calls.
import { ScheduledCalls } from '../../../../features/cti/ScheduledCalls.tsx';
import {
  scheduledCallsPath,
  type ScheduledCall,
} from '../../../../features/cti/scheduled-calls-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function ScheduledCallsPage() {
  const t = await getT();
  const session = await requireSession('/cti/scheduled');
  const response = await apiFetch(session, scheduledCallsPath());
  if (response.status === 403) return <Forbidden title="cti.scheduled.mine" />;
  if (response.status !== 404 && !response.ok) {
    throw new Error(`scheduled calls: ${response.status}`);
  }
  const calls = response.ok ? ((await response.json()) as { items: ScheduledCall[] }).items : null;
  return (
    <main className="flex max-w-5xl flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('cti.scheduled.mine')}</h1>
      {calls ? (
        <>
          <p className="text-sm">{t('cti.scheduled.intro')}</p>
          <ScheduledCalls calls={calls} showRelated />
        </>
      ) : (
        <p>{t('cti.scheduled.off')}</p>
      )}
    </main>
  );
}
