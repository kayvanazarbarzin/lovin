import { describe, expect, it } from 'vitest';
import { periodBounds } from './quota-period.ts';

const iso = (bounds: { startsAt: Date; endsAt: Date }) => [
  bounds.startsAt.toISOString(),
  bounds.endsAt.toISOString(),
];

describe('quota periods', () => {
  it('bounds a Jalali month at Tehran midnights', () => {
    // 1 Mehr 1405 = 23 Sep 2026; 1 Aban 1405 = 23 Oct 2026 (Iran has no daylight saving since 2022).
    expect(iso(periodBounds({ kind: 'month', year: 1405, number: 7 }, 'Asia/Tehran'))).toEqual([
      '2026-09-22T20:30:00.000Z',
      '2026-10-22T20:30:00.000Z',
    ]);
  });

  it('ends the last quarter at the first day of the next Jalali year', () => {
    expect(iso(periodBounds({ kind: 'quarter', year: 1405, number: 4 }, 'Asia/Tehran'))).toEqual([
      '2026-12-21T20:30:00.000Z',
      '2027-03-20T20:30:00.000Z',
    ]);
  });

  it('follows the tenant time zone', () => {
    const [start] = iso(periodBounds({ kind: 'quarter', year: 1405, number: 1 }, 'UTC'));
    expect(start).toBe('2026-03-21T00:00:00.000Z');
  });
});
