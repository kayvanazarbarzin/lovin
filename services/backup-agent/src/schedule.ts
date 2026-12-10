// When a base backup is due (T-413). The interval counts from the start of the last successful run;
// a failed run is retried after five minutes (or the interval, if shorter), never in a tight loop.
// Every `full_every`-th backup is full; so is the first one, and the first after archiving was off
// or the target folder changed (`forceFull`), because the WAL chain behind it has a gap.
import type { BackupSchedule } from '@lavin/settings';
import type { History } from './runs.ts';

const RETRY_MS = 5 * 60_000;

export function dueBackup(input: {
  schedule: BackupSchedule;
  history: History;
  now: Date;
  forceFull: boolean;
}): 'full' | 'incr' | null {
  const { schedule, history } = input;
  if (!schedule.enabled) return null;
  const interval = schedule.interval_minutes * 60_000;
  const since = (at: Date | null) => (at ? input.now.getTime() - at.getTime() : Infinity);
  if (since(history.lastSuccessAt) < interval) return null;
  if (since(history.lastAttemptAt) < Math.min(interval, RETRY_MS)) return null;
  const fullDue = history.sinceFull === null || history.sinceFull + 1 >= schedule.full_every;
  return input.forceFull || fullDue ? 'full' : 'incr';
}
