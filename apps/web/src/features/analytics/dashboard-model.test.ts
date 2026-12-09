import { describe, expect, it } from 'vitest';
import { apiQuery, lastDay, nextDayStart, pageHref, readFilters } from './dashboard-model.ts';

/** 11 Dey 1405 and 11 Bahman 1405 at 00:00 in Tehran (UTC+03:30). */
const DEY_11 = '2026-12-31T20:30:00.000Z';
const BAHMAN_11 = '2027-01-30T20:30:00.000Z';

describe('dashboard filters in the URL', () => {
  it('keeps valid filters and drops the rest', () => {
    expect(
      readFilters({
        from: DEY_11,
        to: 'not a date',
        channel: 'all',
        campaign_id: 'x',
        team_id: '6f1c0c2e-6a51-4c8e-9b41-0b6f0c8d2a11',
      }),
    ).toEqual({ from: DEY_11, team_id: '6f1c0c2e-6a51-4c8e-9b41-0b6f0c8d2a11' });
  });

  it('sends the API the start of the day after the last chosen day', () => {
    expect(nextDayStart(BAHMAN_11)).toBe('2027-01-31T20:30:00.000Z');
    expect(nextDayStart('2027-01-31T20:29:59.999Z')).toBe('2027-01-31T20:30:00.000Z');
    // Esfand 29, 1405 (not a leap year) → Farvardin 1, 1406
    expect(nextDayStart('2027-03-19T20:30:00.000Z')).toBe('2027-03-20T20:30:00.000Z');
    const query = new URLSearchParams(apiQuery({ from: DEY_11, to: BAHMAN_11 }, { status: 'new' }));
    expect(Object.fromEntries(query)).toEqual({
      from: DEY_11,
      to: '2027-01-31T20:30:00.000Z',
      status: 'new',
    });
  });

  it('shows the day before an exclusive end as the last day', () => {
    expect(lastDay('2027-01-31T20:30:00.000Z')).toBe('2027-01-31T20:29:59.999Z');
  });

  it('drilldown links keep the filters and let the drilldown key win', () => {
    expect(
      pageHref('/analytics/leads', { from: DEY_11, channel: 'bale' }, { channel: 'form' }),
    ).toBe(`/analytics/leads?from=${encodeURIComponent(DEY_11)}&channel=form`);
    expect(pageHref('/analytics', {})).toBe('/analytics');
  });
});
