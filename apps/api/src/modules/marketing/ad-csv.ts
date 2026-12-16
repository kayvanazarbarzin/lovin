// Rows of an ad platform's daily report (T-505): one row per ad set and day with spend,
// impressions and clicks, read through the platform's template (`ad-platforms.ts`). Days are
// Jalali (1405/09/01) or Gregorian (2026-11-22); Persian digits and thousands separators are
// accepted. Every problem is reported with its row and column and the caller saves nothing when
// there is one; the same ad set and day twice in one file is a problem too.
import { toLatinDigits } from '@lavin/i18n';
import { parseCsv, type CsvRecord } from '../../csv.ts';
import {
  columnOf,
  REQUIRED_AD_COLUMNS,
  TEMPLATES,
  type AdColumn,
  type Platform,
} from './ad-platforms.ts';
import { dayStart } from './cost-csv.ts';

export const MAX_AD_ROWS = 5000;

export interface AdRow {
  line: number;
  externalId: string;
  /** Gregorian `YYYY-MM-DD`. */
  day: string;
  /** Decimal text with at most two fraction digits. */
  spend: string;
  impressions: number;
  clicks: number;
  currency: string | null;
  estimated: boolean;
}

export interface AdIssue {
  line: number;
  column: string;
  code: string;
}

const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;
const COUNT = /^\d{1,15}$/;
const YES = new Set(['yes', 'true', '1', 'بله']);
const NO = new Set(['', 'no', 'false', '0', 'خیر']);

// Thousands separators (, ٬ and spaces) go; the Persian decimal separator ٫ becomes a dot.
const number = (text: string) => text.replace(/[,٬\s]/g, '').replace('٫', '.');

function readHeader(platform: Platform, record: CsvRecord | undefined, issues: AdIssue[]) {
  const columns = (record?.cells ?? []).map((cell) => columnOf(platform, cell) ?? null);
  for (const column of REQUIRED_AD_COLUMNS)
    if (!columns.includes(column)) {
      const header = TEMPLATES[platform][column]?.[0] ?? column;
      issues.push({ line: 1, column: header, code: 'missing_column' });
    }
  return columns;
}

export type Cells = Partial<Record<AdColumn, string>>;

function cellsOf(columns: (AdColumn | null)[], record: CsvRecord): Cells {
  const cells: Cells = {};
  columns.forEach((column, index) => {
    if (column) cells[column] = toLatinDigits(record.cells[index] ?? '').trim();
  });
  return cells;
}

/** One row from its cell texts (Latin digits), or null after reporting its problems. */
export function readAdCells(line: number, cells: Cells, issues: AdIssue[]): AdRow | null {
  const before = issues.length;
  const report = (column: AdColumn, code: string) => issues.push({ line, column, code });
  const externalId = cells.ad_set_id ?? '';
  if (!externalId || externalId.length > 100) report('ad_set_id', 'invalid_id');
  const start = dayStart(cells.day ?? '', 'UTC');
  if (!start) report('day', 'invalid_date');
  const spend = number(cells.spend ?? '');
  if (!AMOUNT.test(spend)) report('spend', 'invalid_amount');
  const [impressions, clicks] = (['impressions', 'clicks'] as const).map((column) => {
    const value = number(cells[column] ?? '');
    if (!COUNT.test(value)) report(column, 'invalid_count');
    return Number(value);
  }) as [number, number];
  const currency = (cells.currency ?? '').toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency)) report('currency', 'invalid_currency');
  const flag = (cells.estimated ?? '').toLowerCase();
  if (!YES.has(flag) && !NO.has(flag)) report('estimated', 'invalid_flag');
  if (issues.length > before || !start) return null;
  const day = start.toISOString().slice(0, 10);
  const estimated = YES.has(flag);
  return { line, externalId, day, spend, impressions, clicks, currency, estimated };
}

export function rejectDuplicates(rows: AdRow[], issues: AdIssue[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.externalId}\u0000${row.day}`;
    if (seen.has(key)) issues.push({ line: row.line, column: 'day', code: 'duplicate_row' });
    seen.add(key);
  }
}

/** All rows, or the problems found (then `rows` must not be saved). */
export function readAdCsv(platform: Platform, text: string) {
  const issues: AdIssue[] = [];
  const [header, ...records] = parseCsv(text);
  const columns = readHeader(platform, header, issues);
  if (records.length === 0) issues.push({ line: 1, column: '', code: 'no_rows' });
  if (records.length > MAX_AD_ROWS) issues.push({ line: 1, column: '', code: 'too_many_rows' });
  if (issues.length) return { rows: [], issues };
  const rows: AdRow[] = [];
  for (const record of records) {
    if (record.cells.length !== columns.length) {
      issues.push({ line: record.line, column: '', code: 'wrong_cell_count' });
      continue;
    }
    const row = readAdCells(record.line, cellsOf(columns, record), issues);
    if (row) rows.push(row);
  }
  rejectDuplicates(rows, issues);
  return { rows: issues.length ? [] : rows, issues };
}
