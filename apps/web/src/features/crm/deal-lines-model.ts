// Product lines of a deal (T-554): the API's view, the rows being edited (quantity and discount as
// typed; Persian digits and separators accepted) and the PUT body. The API prices every line from
// the synced ERP products and checks everything again.
import { toLatinDigits, type MessageKey } from '@lavin/i18n';

export interface DealLine {
  line_no: number;
  product_id: string;
  name: string;
  code: string | null;
  unit: string | null;
  quantity: number;
  unit_price: number;
  discount_percent: number;
  net: number;
}

export interface DealLines {
  deal_id: string;
  version: number;
  currency: string | null;
  lines: DealLine[];
  net_total: number;
  vat_percent: number;
  vat: number;
  gross_total: number;
}

export interface ErpProduct {
  id: string;
  name: string;
  code: string | null;
  unit: string | null;
  price: number | null;
  currency: string | null;
}

export interface LineRow {
  product_id: string;
  name: string;
  code: string | null;
  unit: string | null;
  /** Null for a product added in this edit: the API prices it on save. */
  unit_price: number | null;
  quantity: string;
  discount: string;
}

export interface LineInput {
  product_id: string;
  quantity: number;
  discount_percent: number;
}

export const rowsOf = (view: DealLines): LineRow[] =>
  view.lines.map((line) => ({
    product_id: line.product_id,
    name: line.name,
    code: line.code,
    unit: line.unit,
    unit_price: line.unit_price,
    quantity: String(line.quantity),
    discount: String(line.discount_percent),
  }));

export const rowOf = (product: ErpProduct): LineRow => ({
  product_id: product.id,
  name: product.name,
  code: product.code,
  unit: product.unit,
  unit_price: null,
  quantity: '1',
  discount: '0',
});

/** A typed decimal (`۱٫۵`, `1,000`) with at most `places` decimals, else null. */
export function decimalOf(text: string, places: number): number | null {
  const plain = toLatinDigits(text.trim())
    .replace(/[,٬\s]/gu, '')
    .replace('٫', '.');
  const pattern = new RegExp(`^\\d{1,12}(\\.\\d{1,${String(places)}})?$`, 'u');
  return pattern.test(plain) ? Number(plain) : null;
}

export type LinesBody = { lines: LineInput[] } | { problem: MessageKey; row: number };

/** The PUT body, or the first row whose quantity or discount is not valid. */
export function linesBody(rows: LineRow[]): LinesBody {
  const lines: LineInput[] = [];
  for (const [index, row] of rows.entries()) {
    const quantity = decimalOf(row.quantity, 3);
    if (quantity === null || quantity <= 0)
      return { problem: 'dealLines.problem.quantity', row: index + 1 };
    const discount = decimalOf(row.discount || '0', 2);
    if (discount === null || discount > 100)
      return { problem: 'dealLines.problem.discount', row: index + 1 };
    lines.push({ product_id: row.product_id, quantity, discount_percent: discount });
  }
  return { lines };
}

/** The saved net of a row when it is unchanged since the last save, else null (shown after save). */
export function savedNet(view: DealLines, row: LineRow): number | null {
  const line = view.lines.find((item) => item.product_id === row.product_id);
  if (!line) return null;
  const same =
    decimalOf(row.quantity, 3) === line.quantity &&
    decimalOf(row.discount || '0', 2) === line.discount_percent;
  return same ? line.net : null;
}

/** The API's refusals of a save, for `problemKey`. */
export const LINE_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  UNKNOWN_PRODUCT: 'dealLines.problem.unknownProduct',
  PRODUCT_WITHOUT_PRICE: 'dealLines.problem.noPrice',
  CURRENCY_MISMATCH: 'dealLines.problem.currency',
  DUPLICATE_PRODUCT: 'dealLines.problem.duplicate',
  VERSION_CONFLICT: 'crm.problem.stale',
  VALIDATION_FAILED: 'crm.problem.invalid',
};
