import { describe, expect, it } from 'vitest';
import { pickSlots, rankSlots, suggestSlots, type Candidate } from './publish-slots.ts';

const hour = (at: string, weekday: number, h: number, taken = false): Candidate => ({
  at: new Date(at),
  weekday,
  hour: h,
  taken,
});
const candidates = [
  hour('2027-01-06T04:30:00Z', 3, 8, true),
  hour('2027-01-09T06:30:00Z', 6, 10),
  hour('2027-01-13T04:30:00Z', 3, 8),
];
const stat = (weekday: number, h: number, samples: number, clicks: number) => ({
  weekday,
  hour: h,
  samples,
  impressions: 1000,
  clicks,
});
const rule = { min_samples: 3, default_slots: [{ weekday: 6, hour: 10 }] };

describe('rankSlots', () => {
  it('drops slots under the minimum and orders by rate, then samples', () => {
    const ranked = rankSlots([stat(1, 9, 2, 900), stat(6, 10, 3, 80), stat(3, 8, 4, 80)], 3);
    expect(ranked.map((slot) => [slot.weekday, slot.hour])).toEqual([
      [3, 8],
      [6, 10],
    ]);
  });
});

describe('pickSlots', () => {
  it('takes the first free occurrence of each slot', () => {
    const picks = pickSlots([stat(3, 8, 3, 120)], candidates, 3);
    expect(picks).toEqual([
      {
        at: '2027-01-13T04:30:00.000Z',
        weekday: 3,
        hour: 8,
        rate: 0.12,
        samples: 3,
        clicks: 120,
        impressions: 1000,
      },
    ]);
  });
});

describe('suggestSlots', () => {
  it('falls back to the default slots with the reason when no slot has enough samples', () => {
    const result = suggestSlots({ stats: [stat(3, 8, 2, 120)], candidates, count: 3 }, rule);
    expect(result).toMatchObject({ source: 'default', reason: 'not_enough_data' });
    expect(result.items).toEqual([
      expect.objectContaining({ weekday: 6, hour: 10, rate: null, samples: 0 }),
    ]);
  });
});
