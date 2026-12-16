import { adsHttpSchema } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import { localDay, pullRange, rangeValues, readAnswer } from './ad-answer.ts';

const definition = adsHttpSchema.parse({
  request: { method: 'GET', url: 'https://ads.example.com/report?from={from}&to={to}' },
  items: 'data.rows',
  fields: { ad_set_id: 'id', day: 'date', spend: 'cost', impressions: 'views', clicks: 'clicks' },
  secrets: {},
});

describe('ad connector answers (T-508)', () => {
  it('pulls yesterday back over the lookback, and fills a gap up to 30 days', () => {
    expect(pullRange({ today: '2026-12-16', syncedThrough: null, lookbackDays: 3 })).toEqual({
      from: '2026-12-13',
      to: '2026-12-15',
    });
    const gap = pullRange({ today: '2026-12-16', syncedThrough: '2026-12-08', lookbackDays: 3 });
    expect(gap).toEqual({ from: '2026-12-09', to: '2026-12-15' });
    const old = pullRange({ today: '2026-12-16', syncedThrough: '2026-01-01', lookbackDays: 3 });
    expect(old).toEqual({ from: '2026-11-16', to: '2026-12-15' });
    expect(localDay(new Date('2026-12-15T21:00:00Z'), 'Asia/Tehran')).toBe('2026-12-16');
    expect(rangeValues({ from: '2026-12-13', to: '2026-12-15' }, 'acc-1')).toEqual({
      from: '2026-12-13',
      to: '2026-12-15',
      from_jalali: '1405/09/22',
      to_jalali: '1405/09/24',
      account: 'acc-1',
    });
  });

  it('reads rows with Jalali days, Persian digits, tomans and micros', () => {
    const answer = {
      data: {
        rows: [
          { id: 'set-1', date: '1405/09/24', cost: '۱۲٬۵۰۰', views: 1000, clicks: '۳۰' },
          { id: 'set-2', date: '2026-12-15T00:00:00Z', cost: 99.5, views: '20', clicks: 0 },
        ],
      },
    };
    const rows = readAnswer(answer, definition);
    expect(rows.map((row) => [row.externalId, row.day, row.spend, row.clicks])).toEqual([
      ['set-1', '2026-12-15', '12500', 30],
      ['set-2', '2026-12-15', '99.5', 0],
    ]);
    const toman = readAnswer(answer, { ...definition, spend_unit: 'toman' });
    expect(toman.map((row) => row.spend)).toEqual(['125000.00', '995.00']);
    const micros = { data: { rows: [{ ...answer.data.rows[1], cost: 1_234_567 }] } };
    expect(readAnswer(micros, { ...definition, spend_unit: 'micros' })[0]?.spend).toBe('1.23');
  });

  it('refuses an answer without the rows array or with a bad row', () => {
    expect(() => readAnswer({ data: {} }, definition)).toThrow('invalid_answer');
    const bad = { data: { rows: [{ id: 'set-1', date: 'yesterday', cost: 1, views: 1 }] } };
    expect(() => readAnswer(bad, definition)).toThrow('invalid_answer:day:invalid_date');
    const twice = { data: { rows: [bad.data.rows[0], bad.data.rows[0]].map(fix) } };
    expect(() => readAnswer(twice, definition)).toThrow('invalid_answer:day:duplicate_row');
  });
});

function fix(row: object | undefined) {
  return { ...row, date: '2026-12-15', clicks: 1 };
}
