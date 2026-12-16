// An ad platform's answer read through the admin's connector definition (T-508): the rows array at
// `items`, each row's cells at the `fields` paths, then the same checks as a CSV import row
// (`readAdCells`: day Jalali or Gregorian, Persian digits, amounts with at most two decimals).
// The pull's day range is tenant-local: yesterday back over `lookback_days`, and back to the day
// after the last successful pull when that is older (at most 30 days).
import { valueAt, textAt } from '@lavin/channel-gateway';
import { jalaliOf, toLatinDigits } from '@lavin/i18n';
import type { AdsHttpDefinition } from '@lavin/settings';
import { MAX_AD_ROWS, readAdCells, rejectDuplicates, type AdIssue, type AdRow } from './ad-csv.ts';

const DAY_MS = 86_400_000;
const MAX_DAYS = 30;

export class AdAnswerError extends Error {}

/** `YYYY-MM-DD` of an instant in a time zone. */
export function localDay(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export interface DayRange {
  from: string;
  to: string;
}

export function pullRange(input: {
  today: string;
  syncedThrough: string | null;
  lookbackDays: number;
}): DayRange {
  const to = addDays(input.today, -1);
  const recent = addDays(to, 1 - input.lookbackDays);
  const earliest = addDays(to, 1 - MAX_DAYS);
  const gap = input.syncedThrough ? addDays(input.syncedThrough, 1) : recent;
  const from = gap < recent ? (gap < earliest ? earliest : gap) : recent;
  return { from, to };
}

function jalali(day: string): string {
  const date = jalaliOf(new Date(`${day}T00:00:00Z`), 'UTC');
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.year}/${pad(date.month)}/${pad(date.day)}`;
}

/** Placeholder values of one pull (secrets are added by the caller). */
export function rangeValues(range: DayRange, account: string): Record<string, string> {
  const { from, to } = range;
  return { from, to, from_jalali: jalali(from), to_jalali: jalali(to), account };
}

/** Spend text in the account's unit: tomans → rials (×10), micros → units (÷ 1 000 000). */
function spendText(text: string, unit: AdsHttpDefinition['spend_unit']): string {
  if (unit === 'unit') return text;
  const value = Number(text.replace(/[,٬\s]/g, '').replace('٫', '.'));
  if (!Number.isFinite(value) || value < 0) return 'invalid';
  const cents = unit === 'toman' ? Math.round(value * 1000) : Math.round(value / 10_000);
  return (cents / 100).toFixed(2);
}

const dayText = (text: string) =>
  /^(\d{4}[-/]\d{1,2}[-/]\d{1,2})(?:[T ].*)?$/.exec(text)?.[1] ?? text;

function cellsOf(item: unknown, definition: AdsHttpDefinition) {
  const read = (path: string | undefined) =>
    path ? toLatinDigits(textAt(item, path) ?? '').trim() : '';
  const { fields } = definition;
  return {
    ad_set_id: read(fields.ad_set_id),
    day: dayText(read(fields.day)),
    spend: spendText(read(fields.spend), definition.spend_unit),
    impressions: read(fields.impressions),
    clicks: read(fields.clicks),
    currency: read(fields.currency),
  };
}

/** The answer's rows; throws `AdAnswerError` with a short code when it cannot be used. */
export function readAnswer(answer: unknown, definition: AdsHttpDefinition): AdRow[] {
  const items = definition.items ? valueAt(answer, definition.items) : answer;
  if (!Array.isArray(items)) throw new AdAnswerError('invalid_answer');
  if (items.length > MAX_AD_ROWS) throw new AdAnswerError('too_many_rows');
  const issues: AdIssue[] = [];
  const rows: AdRow[] = [];
  items.forEach((item, index) => {
    const row = readAdCells(index + 1, cellsOf(item, definition), issues);
    if (row) rows.push(row);
  });
  rejectDuplicates(rows, issues);
  const first = issues[0];
  if (first) throw new AdAnswerError(`invalid_answer:${first.column}:${first.code}`);
  return rows;
}
