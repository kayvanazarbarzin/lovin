// CSV text of an export (T-331): UTF-8 with a byte-order mark so Excel reads Persian, CRLF rows,
// RFC 4180 quoting, and cells that a spreadsheet would run as a formula prefixed with an
// apostrophe. Dates are Jalali in the tenant's zone with Latin digits (sortable, Excel-safe).
import { jalaliOf } from '@lavin/i18n';

const BOM = '\uFEFF';
const FORMULA = /^[=+\-@\t\r]/u;
const pad = (value: number) => String(value).padStart(2, '0');

export function jalaliText(date: Date, timeZone: string): string {
  const { year, month, day, hour, minute } = jalaliOf(date, timeZone);
  return `${year}/${pad(month)}/${pad(day)} ${pad(hour)}:${pad(minute)}`;
}

export function csvCell(value: string): string {
  const safe = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvText(header: string[], rows: string[][]): string {
  const lines = [header, ...rows].map((cells) => cells.map(csvCell).join(','));
  return BOM + lines.join('\r\n') + '\r\n';
}
