// The call-now form (T-600), the scheduled-call form (T-585) and, under it, the calls the caller
// booked from this record (T-591), for the contact, case, lead (T-602) and deal (T-603) pages of a
// user with `cti.call.dial`.
// The list is left out when the API does not serve it (feature off); the scheduling form then still
// answers with its own problem text, and calling now does not need the feature.
import type { Session } from '../../lib/auth/store.ts';
import { DialCall } from './DialCall.tsx';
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
      <DialCall number={number} related={related} />
      <ScheduleCall number={number} related={related} />
      {calls ? <ScheduledCalls calls={calls} /> : null}
    </div>
  );
}
