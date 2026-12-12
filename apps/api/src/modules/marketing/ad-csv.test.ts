import { describe, expect, it } from 'vitest';
import { readAdCsv } from './ad-csv.ts';
import { columnOf, templateHeader, weakest } from './ad-platforms.ts';

describe('ad platform templates', () => {
  it('matches platform headers without case or a parenthesised suffix', () => {
    expect(columnOf('meta', 'Amount spent (IRR)')).toBe('spend');
    expect(columnOf('meta', 'Clicks (all)')).toBe('clicks');
    expect(columnOf('google_ads', 'impr.')).toBe('impressions');
    expect(columnOf('yektanet', 'هزینه (ریال)')).toBe('spend');
    expect(columnOf('yektanet', 'Cost')).toBeUndefined();
    expect(templateHeader('tapsell')).toBe(
      'تاریخ,شناسه کمپین,نام کمپین,هزینه,تعداد نمایش,تعداد کلیک,برآورد',
    );
  });

  it('takes the weakest label of mixed rows', () => {
    expect(weakest(['api', 'import', 'estimated', 'manual'])).toBe('estimated');
    expect(weakest(['api', 'import'])).toBe('import');
    expect(weakest([])).toBeNull();
  });
});

describe('readAdCsv', () => {
  it('reads a Yektanet export with Jalali days, Persian digits and separators', () => {
    const text = [
      'تاریخ,شناسه تبلیغ,عنوان تبلیغ,هزینه (ریال),نمایش,کلیک,سایر',
      '۱۴۰۵/۰۹/۰۱,ad-7,بنر,"۱٬۲۰۰٬۰۰۰",۱۰۰۰,۲۰,x',
      '1405/09/02,ad-7,بنر,800000,500,10,y',
    ].join('\n');
    const read = readAdCsv('yektanet', text);
    expect(read.issues).toEqual([]);
    expect(read.rows[0]).toMatchObject({
      externalId: 'ad-7',
      day: '2026-11-22',
      spend: '1200000',
      impressions: 1000,
      clicks: 20,
      estimated: false,
    });
    expect(read.rows[1]?.day).toBe('2026-11-23');
  });

  it('reports every bad cell, missing columns and duplicate days; returns no rows', () => {
    const text = [
      'Day,Ad group ID,Cost,Impr.,Clicks,estimated',
      '2026-11-22,g1,12.345,10,1,',
      '2026-11-31,g1,10,ten,1,maybe',
      '2026-11-23,g1,10,10,1,yes',
      '2026-11-23,g1,10,10,1,no',
    ].join('\n');
    const read = readAdCsv('google_ads', text);
    expect(read.rows).toEqual([]);
    expect(read.issues).toEqual([
      { line: 2, column: 'spend', code: 'invalid_amount' },
      { line: 3, column: 'day', code: 'invalid_date' },
      { line: 3, column: 'impressions', code: 'invalid_count' },
      { line: 3, column: 'estimated', code: 'invalid_flag' },
      { line: 5, column: 'day', code: 'duplicate_row' },
    ]);
    expect(readAdCsv('meta', 'Day,Ad set ID\n2026-11-22,a').issues).toEqual([
      { line: 1, column: 'Amount spent', code: 'missing_column' },
      { line: 1, column: 'Impressions', code: 'missing_column' },
      { line: 1, column: 'Clicks (all)', code: 'missing_column' },
    ]);
  });
});
