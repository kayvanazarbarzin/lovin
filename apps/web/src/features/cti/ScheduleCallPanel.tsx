// The scheduled-call form (T-585) and, under it, the calls the caller booked from this record
// (T-591), for the contact and case pages. The list is left out when the API does not serve it
// (feature off); the form then still answers with its own problem text.
import type { Session } from '../../lib/auth/store.ts';
import type { Related } from './schedule-call-model.ts';
import { ScheduleCall } from './ScheduleCall.tsx';
import { loadScheduledCalls } from './scheduled-calls-load.ts';
import { ScheduledCalls } from './ScheduledCalls.tsx';

interface Props {
  session: Session;
  number: string | null;
  related: Related;
}

export async function ScheduleCallPanel({ session, number, related }: Props) {
  const calls = await loadScheduledCalls(session, related);
  return (
    <div className="flex flex-col gap-4">
      <ScheduleCall number={number} related={related} />
      {calls ? <ScheduledCalls calls={calls} /> : null}
    </div>
  );
}
