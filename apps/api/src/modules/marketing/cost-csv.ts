// Rows of a cost CSV (T-329): header `campaign_id,touchpoint_id,amount,currency,period_start,
// period_end,source,note` (any order; touchpoint_id, currency and note may be left out). Days are
// Jalali (1405/09/01) or Gregorian (2026-11-22) and both ends are included; they become the
// instants the first day starts and the day after the last one starts, in the tenant's time zone.
// Persian digits and separators are accepted. Every problem is reported with its row and column;
// the caller saves nothing when there is one.
import { fromJalali, jalaliOf, normalizePersian, toLatinDigits } from '@lavin/i18n';
import { parseCsv, type CsvRecord } from '../../csv.ts';

const COLUMNS = [
  'campaign_id',
  'touchpoint_id',
  'amount',
  'currency',
  'period_start',
  'period_end',
  'source',
  'note',
] as const;
type Column = (typeof COLUMNS)[number];
const REQUIRED: readonly Column[] = [
  'campaign_id',
  'amount',
  'period_start',
  'period_end',
  'source',
];
export const MAX_COST_ROWS = 5000;

export interface CostRow {
  line: number;
  campaignId: string;
  touchpointId: string | null;
  /** Decimal text with at most two fraction digits. */
  amount: string;
  currency: string | null;
  startsAt: Date;
  endsAt: Date;
  source: string;
  note: string;
}

export interface CostIssue {
  line: number;
  column: string;
  code: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;
/** Years below this are Jalali; Gregorian years in use are far above it. */
const JALALI_BEFORE = 1700;

/** The instant the day starts in `timeZone`, or null for text that is not a real day. */
export function dayStart(text: string, timeZone: string): Date | null {
  const match = DAY.exec(text);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  if (year >= JALALI_BEFORE) {
    const utc = new Date(Date.UTC(year, month - 1, day));
    if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1) return null;
    const jalali = jalaliOf(utc, 'UTC');
    return fromJalali({ year: jalali.year, month: jalali.month, day: jalali.day }, timeZone);
  }
  try {
    return fromJalali({ year, month, day }, timeZone);
  } catch {
    return null;
  }
}

/** The start of the next day in `timeZone` (days are 23–25 hours long around clock changes). */
export function nextDayStart(start: Date, timeZone: string): Date {
  const local = jalaliOf(new Date(start.getTime() + 36 * 3_600_000), timeZone);
  return fromJalali({ year: local.year, month: local.month, day: local.day }, timeZone);
}

function readHeader(record: CsvRecord | undefined, issues: CostIssue[]) {
  const names = (record?.cells ?? []).map((cell) => cell.trim().toLowerCase());
  for (const name of names)
    if (!COLUMNS.includes(name as Column))
      issues.push({ line: 1, column: name, code: 'unknown_column' });
  for (const name of REQUIRED)
    if (!names.includes(name)) issues.push({ line: 1, column: name, code: 'missing_column' });
  return names;
}

type Cells = Partial<Record<Column, string>>;

function cellsOf(names: string[], record: CsvRecord): Cells {
  const cells: Cells = {};
  names.forEach((name, index) => {
    cells[name as Column] = toLatinDigits(record.cells[index] ?? '').trim();
  });
  return cells;
}

type Report = (column: Column, code: string) => null;

function readIds(cells: Cells, report: Report) {
  const id = (column: 'campaign_id' | 'touchpoint_id') =>
    UUID.test(cells[column] ?? '') ? (cells[column] as string) : report(column, 'invalid_id');
  return {
    campaignId: id('campaign_id'),
    touchpointId: cells.touchpoint_id ? id('touchpoint_id') : null,
  };
}

function readMoney(cells: Cells, report: Report) {
  // Thousands separators (, ٬ and spaces) go; the Persian decimal separator ٫ becomes a dot.
  const amount = (cells.amount ?? '').replace(/[,\u066c\s]/g, '').replace('\u066b', '.');
  if (!AMOUNT.test(amount)) report('amount', 'invalid_amount');
  const currency = (cells.currency ?? '').toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency)) report('currency', 'invalid_currency');
  return { amount, currency: currency || null };
}

function readPeriod(cells: Cells, timeZone: string, report: Report) {
  const startsAt = dayStart(cells.period_start ?? '', timeZone);
  const lastDay = dayStart(cells.period_end ?? '', timeZone);
  if (!startsAt) report('period_start', 'invalid_date');
  if (!lastDay) report('period_end', 'invalid_date');
  if (!startsAt || !lastDay) return null;
  if (lastDay < startsAt) return report('period_end', 'before_start');
  return { startsAt, endsAt: nextDayStart(lastDay, timeZone) };
}

function readTexts(cells: Cells, report: Report) {
  const source = normalizePersian(cells.source ?? '');
  if (!source) report('source', 'required');
  if (source.length > 100) report('source', 'too_long');
  const note = normalizePersian(cells.note ?? '');
  if (note.length > 500) report('note', 'too_long');
  return { source, note };
}

function readRow(record: CsvRecord, cells: Cells, timeZone: string, issues: CostIssue[]) {
  const before = issues.length;
  const report: Report = (column, code) => {
    issues.push({ line: record.line, column, code });
    return null;
  };
  const ids = readIds(cells, report);
  const money = readMoney(cells, report);
  const period = readPeriod(cells, timeZone, report);
  const texts = readTexts(cells, report);
  if (issues.length > before || !ids.campaignId || !period) return null;
  return {
    line: record.line,
    campaignId: ids.campaignId,
    touchpointId: ids.touchpointId,
    amount: money.amount,
    currency: money.currency,
    ...period,
    ...texts,
  };
}

/** All rows, or the problems found (then `rows` must not be saved). */
export function readCostCsv(text: string, timeZone: string) {
  const issues: CostIssue[] = [];
  const [header, ...records] = parseCsv(text);
  const names = readHeader(header, issues);
  if (records.length === 0) issues.push({ line: 1, column: '', code: 'no_rows' });
  if (records.length > MAX_COST_ROWS) issues.push({ line: 1, column: '', code: 'too_many_rows' });
  if (issues.length) return { rows: [], issues };
  const rows: CostRow[] = [];
  for (const record of records) {
    if (record.cells.length !== names.length) {
      issues.push({ line: record.line, column: '', code: 'wrong_cell_count' });
      continue;
    }
    const row = readRow(record, cellsOf(names, record), timeZone, issues);
    if (row) rows.push(row);
  }
  return { rows: issues.length ? [] : rows, issues };
}
