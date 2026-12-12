import { describe, expect, it } from 'vitest';
import { figureText, forecastHref, percentText, selectionOf } from './forecast-model.ts';

// 2026-12-12 10:00 Tehran = 21 Azar 1405.
const NOW = new Date('2026-12-12T06:30:00Z');
const OWNER = '6f1c0d2e-8a4b-4c3d-9e5f-0a1b2c3d4e5f';

describe('forecast page model (T-504)', () => {
  it('reads the selection from the address, falling back to the current period', () => {
    expect(selectionOf({}, NOW)).toEqual({
      kind: 'month',
      year: 1405,
      number: 9,
      by: 'user',
      owner: null,
    });
    expect(selectionOf({ kind: 'quarter', year: '۱۴۰۶', number: '2', by: 'team' }, NOW)).toEqual({
      kind: 'quarter',
      year: 1406,
      number: 2,
      by: 'team',
      owner: null,
    });
    const odd = selectionOf({ kind: 'quarter', number: '7', by: 'x', owner: 'nope' }, NOW);
    expect(odd).toEqual({ kind: 'quarter', year: 1405, number: 3, by: 'user', owner: null });
    expect(selectionOf({ owner: OWNER }, NOW).owner).toBe(OWNER);
  });

  it('links an owner and writes figures', () => {
    const selection = selectionOf({ by: 'team' }, NOW);
    expect(forecastHref(selection, OWNER)).toBe(
      `/analytics/forecast?kind=month&year=1405&number=9&by=team&owner=${OWNER}`,
    );
    expect(figureText(850000, 'fa')).toBe('۸۵۰٬۰۰۰');
    expect(figureText(null, 'fa')).toBe('—');
    expect(percentText(50, 'en')).toBe('50%');
    expect(percentText(33.3, 'en')).toBe('33.3%');
  });
});
