import { describe, expect, it } from 'vitest';
import {
  attainment,
  counts,
  dealsByOwner,
  figuresOf,
  periodWindow,
  type ForecastDeal,
} from './forecast.ts';
import { weekStart } from './forecast-snapshot.ts';

const TEHRAN = 'Asia/Tehran';
// Azar 1405 = 2026-11-22 … 2026-12-21 (Tehran); "now" is 2026-12-12 10:00 Tehran.
const NOW = new Date('2026-12-12T06:30:00Z');
const AZAR = periodWindow({ kind: 'month', year: 1405, number: 9 }, TEHRAN, NOW);

const deal = (extra: Partial<ForecastDeal>): ForecastDeal => ({
  recordId: 'r',
  title: '',
  ownerId: 'u1',
  teamId: 't1',
  amount: 1000,
  probability: 10,
  status: 'open',
  category: 'pipeline',
  closesOn: null,
  wonAt: null,
  owners: ['u1'],
  ...extra,
});

describe('forecast (T-504)', () => {
  it('reads the period as local days and instants', () => {
    expect(AZAR).toEqual({
      startsAt: new Date('2026-11-21T20:30:00Z'),
      endsAt: new Date('2026-12-21T20:30:00Z'),
      firstDay: '2026-11-22',
      afterDay: '2026-12-22',
      today: '2026-12-12',
    });
  });

  it('counts open deals by expected close day (none = today), won deals by the day won', () => {
    expect(counts(deal({ closesOn: '2026-12-21' }), AZAR)).toBe(true);
    expect(counts(deal({ closesOn: '2026-12-22' }), AZAR)).toBe(false);
    expect(counts(deal({}), AZAR)).toBe(true);
    expect(counts(deal({ category: 'omitted' }), AZAR)).toBe(false);
    const won = deal({ status: 'won', wonAt: new Date('2026-11-21T20:30:00Z') });
    expect(counts(won, AZAR)).toBe(true);
    expect(counts({ ...won, wonAt: new Date('2026-11-21T20:29:59Z') }, AZAR)).toBe(false);
  });

  it('sums weighted, each category and closed-won; attainment to one decimal', () => {
    const deals = [
      deal({ amount: 1_000_000, probability: 60, category: 'commit' }),
      deal({ amount: 2_000_000, probability: 10, category: 'best_case' }),
      deal({ amount: 500_000, probability: 10 }),
      deal({ amount: 3_000_000, probability: 100, status: 'won', wonAt: NOW }),
    ];
    expect(figuresOf(deals)).toEqual({
      closed_won: 3_000_000,
      weighted: 850_000,
      commit: 1_000_000,
      best_case: 2_000_000,
      pipeline: 500_000,
    });
    expect(attainment(3_000_000, 6_000_000)).toBe(50);
    expect(attainment(1, 3)).toBe(33.3);
  });

  it('gives each owner its counted deals', () => {
    const shared = deal({ owners: ['g1', 'g2'] });
    const later = deal({ owners: ['g1'], closesOn: '2027-01-01' });
    const byOwner = dealsByOwner([shared, later], AZAR);
    expect([...byOwner.keys()]).toEqual(['g1', 'g2']);
    expect(byOwner.get('g1')).toEqual([shared]);
  });

  it('starts the week on Saturday in the tenant time zone', () => {
    expect(weekStart(NOW, TEHRAN)).toBe('2026-12-12'); // a Saturday
    expect(weekStart(new Date('2026-12-18T20:00:00Z'), TEHRAN)).toBe('2026-12-12'); // Fri 23:30
    expect(weekStart(new Date('2026-12-18T21:00:00Z'), TEHRAN)).toBe('2026-12-19'); // Sat 00:30
  });
});
