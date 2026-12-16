import { describe, expect, it } from 'vitest';
import {
  decimalOf,
  linesBody,
  rowOf,
  rowsOf,
  savedNet,
  type DealLines,
  type LineRow,
} from './deal-lines-model.ts';

const view: DealLines = {
  deal_id: '00000000-0000-4000-8000-000000000001',
  version: 2,
  currency: 'IRR',
  lines: [
    {
      line_no: 1,
      product_id: 'p-1',
      name: 'کالای یک',
      code: 'A-1',
      unit: 'عدد',
      quantity: 1.5,
      unit_price: 1_000_000,
      discount_percent: 10,
      net: 1_350_000,
    },
  ],
  net_total: 1_350_000,
  vat_percent: 10,
  vat: 135_000,
  gross_total: 1_485_000,
};

const first = rowsOf(view)[0] as LineRow;

describe('deal lines model', () => {
  it('reads Persian digits and separators with the allowed decimals', () => {
    expect(decimalOf('۱٫۵', 3)).toBe(1.5);
    expect(decimalOf('1,000', 3)).toBe(1000);
    expect(decimalOf('۲٬۵۰۰٫۲۵', 2)).toBe(2500.25);
    expect(decimalOf('0.0001', 3)).toBeNull();
    expect(decimalOf('-1', 3)).toBeNull();
    expect(decimalOf('abc', 3)).toBeNull();
  });

  it('builds the PUT body from the rows', () => {
    const rows = [
      ...rowsOf(view),
      rowOf({ id: 'p-2', name: 'دو', code: null, unit: null, price: 5, currency: 'IRR' }),
    ];
    expect(linesBody(rows)).toEqual({
      lines: [
        { product_id: 'p-1', quantity: 1.5, discount_percent: 10 },
        { product_id: 'p-2', quantity: 1, discount_percent: 0 },
      ],
    });
  });

  it('names the first row with a bad quantity or discount', () => {
    expect(linesBody([{ ...first, quantity: '0' }])).toEqual({
      problem: 'dealLines.problem.quantity',
      row: 1,
    });
    expect(linesBody([first, { ...first, product_id: 'p-3', discount: '۱۰۱' }])).toEqual({
      problem: 'dealLines.problem.discount',
      row: 2,
    });
    expect(linesBody([{ ...first, discount: '' }])).toEqual({
      lines: [{ product_id: 'p-1', quantity: 1.5, discount_percent: 0 }],
    });
  });

  it('shows a saved net only while the row is unchanged', () => {
    expect(savedNet(view, first)).toBe(1_350_000);
    expect(savedNet(view, { ...first, quantity: '۱٫۵' })).toBe(1_350_000);
    expect(savedNet(view, { ...first, quantity: '2' })).toBeNull();
    expect(savedNet(view, { ...first, product_id: 'p-9' })).toBeNull();
  });
});
