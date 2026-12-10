// T-329: the CSV reader and the rows of a cost import (days, amounts, problems by row and column).
import { describe, expect, it } from 'vitest';
import { CsvSyntaxError, parseCsv } from '../../csv.ts';
import { dayStart, nextDayStart, readCostCsv } from './cost-csv.ts';

const TEHRAN = 'Asia/Tehran';
const CAMPAIGN = '11111111-2222-4333-8444-555555555555';
const HEADER = 'campaign_id,amount,period_start,period_end,source,note';

describe('parseCsv', () => {
  it('reads quotes, escaped quotes, line breaks in quotes, CRLF, a BOM and blank lines', () => {
    const text = '\uFEFFa,b\r\n"x, y","say ""hi"""\n\n"two\nlines",z';
    expect(parseCsv(text)).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['x, y', 'say "hi"'] },
      { line: 4, cells: ['two\nlines', 'z'] },
    ]);
  });

  it('refuses an unterminated quote and names the row it starts on', () => {
    expect(() => parseCsv('a\n"open,b')).toThrow(CsvSyntaxError);
    try {
      parseCsv('a\n"open,b');
    } catch (error) {
      expect((error as CsvSyntaxError).line).toBe(2);
    }
  });
});

describe('days of a cost period', () => {
  it('reads Jalali and Gregorian days as the start of the Tehran day', () => {
    expect(dayStart('1405/09/01', TEHRAN)?.toISOString()).toBe('2026-11-21T20:30:00.000Z');
    expect(dayStart('2026-11-22', TEHRAN)?.toISOString()).toBe('2026-11-21T20:30:00.000Z');
    expect(nextDayStart(new Date('2026-11-21T20:30:00Z'), TEHRAN).toISOString()).toBe(
      '2026-11-22T20:30:00.000Z',
    );
  });

  it('refuses days that do not exist', () => {
    expect(dayStart('1404/12/30', TEHRAN)).toBeNull();
    expect(dayStart('2026-02-30', TEHRAN)).toBeNull();
    expect(dayStart('22/11/2026', TEHRAN)).toBeNull();
  });
});

describe('readCostCsv', () => {
  it('reads good rows: Persian digits and separators, inclusive last day, no currency', () => {
    const text = `${HEADER}\n${CAMPAIGN},"۱٬۵۰۰٬۰۰۰",۱۴۰۵/۰۹/۰۱,۱۴۰۵/۰۹/۳۰,فاکتور تبلیغ,آذر`;
    const { rows, issues } = readCostCsv(text, TEHRAN);
    expect(issues).toEqual([]);
    expect(rows).toEqual([
      {
        line: 2,
        campaignId: CAMPAIGN,
        touchpointId: null,
        amount: '1500000',
        currency: null,
        startsAt: new Date('2026-11-21T20:30:00Z'),
        endsAt: new Date('2026-12-21T20:30:00Z'),
        source: 'فاکتور تبلیغ',
        note: 'آذر',
      },
    ]);
  });

  it('reports every bad cell by row and column and returns no rows', () => {
    const text = [
      HEADER,
      `${CAMPAIGN},100,1405/09/01,1405/09/02,ok,`,
      `not-an-id,12.345,1405/13/01,1405/09/02,,`,
      `${CAMPAIGN},50,1405/09/10,1405/09/01,x,`,
      `${CAMPAIGN},50`,
    ].join('\n');
    const { rows, issues } = readCostCsv(text, TEHRAN);
    expect(rows).toEqual([]);
    expect(issues).toEqual([
      { line: 3, column: 'campaign_id', code: 'invalid_id' },
      { line: 3, column: 'amount', code: 'invalid_amount' },
      { line: 3, column: 'period_start', code: 'invalid_date' },
      { line: 3, column: 'source', code: 'required' },
      { line: 4, column: 'period_end', code: 'before_start' },
      { line: 5, column: '', code: 'wrong_cell_count' },
    ]);
  });

  it('checks the header: unknown and missing columns, no rows', () => {
    expect(readCostCsv('campaign_id,amount,cost_center', TEHRAN).issues).toEqual([
      { line: 1, column: 'cost_center', code: 'unknown_column' },
      { line: 1, column: 'period_start', code: 'missing_column' },
      { line: 1, column: 'period_end', code: 'missing_column' },
      { line: 1, column: 'source', code: 'missing_column' },
      { line: 1, column: '', code: 'no_rows' },
    ]);
  });
});
