import { describe, expect, it } from 'vitest';
import { cellHref, cohortQuery, monthStart, readSelection, recentMonths } from './cohort-model.ts';

const now = new Date('2026-12-12T08:00:00Z'); // 21 Azar 1405

describe('cohort page choices', () => {
  it('defaults to the last twelve Jalali months and orders a reversed period', () => {
    expect(recentMonths(3, now)).toEqual(['1405-09', '1405-08', '1405-07']);
    expect(readSelection({}, now)).toMatchObject({ from: '1404-10', to: '1405-09', team: null });
    expect(readSelection({ from: '1405-09', to: '1405-07' }, now)).toMatchObject({
      from: '1405-07',
      to: '1405-09',
    });
    expect(readSelection({ team: 'x', offset: '40', month: '1405-13' }, now)).toMatchObject({
      team: null,
      offset: 12,
      month: null,
    });
  });

  it('turns months into Tehran instants and keeps the selection in links', () => {
    expect(monthStart('1405-07')).toBe('2026-09-22T20:30:00.000Z');
    expect(monthStart('1405-12', true)).toBe('2027-03-20T20:30:00.000Z');
    const selection = readSelection({ from: '1405-07', to: '1405-08' }, now);
    expect(cohortQuery(selection).get('to')).toBe('2026-11-21T20:30:00.000Z');
    expect(cellHref(selection, '1405-07', 2)).toBe(
      '/analytics/cohorts?from=1405-07&to=1405-08&month=1405-07&offset=2',
    );
  });
});
