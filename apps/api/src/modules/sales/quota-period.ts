// A quota period (T-503): one Jalali month or quarter of the tenant's time zone, stored as the UTC
// instants of its first moment and of the first moment after it.
import { fromJalali } from '@lavin/i18n';

export interface Period {
  kind: 'month' | 'quarter';
  year: number;
  number: number;
}

export function periodBounds(period: Period, timeZone: string) {
  const first = period.kind === 'month' ? period.number : (period.number - 1) * 3 + 1;
  const after = first + (period.kind === 'month' ? 1 : 3);
  const next =
    after > 12 ? { year: period.year + 1, month: 1 } : { year: period.year, month: after };
  return {
    startsAt: fromJalali({ year: period.year, month: first, day: 1 }, timeZone),
    endsAt: fromJalali({ ...next, day: 1 }, timeZone),
  };
}
