// Jalali (Solar Hijri) ⇄ UTC on top of ICU's Persian calendar (Intl), so parsing and display agree.
// Storage is always a UTC instant; Jalali exists only at the UI/input/export boundary (AGENTS §4).
// Wall times are resolved like Temporal's "compatible": a time skipped by a DST jump moves forward,
// a repeated time takes the earlier instant. Iran used DST until 2022.
export const TEHRAN = 'Asia/Tehran';
const DAY = 86_400_000;

export interface JalaliDate {
  year: number;
  month: number;
  day: number;
}
export interface JalaliDateTime extends JalaliDate {
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(calendar: 'persian' | 'gregory', timeZone: string) {
  const key = calendar + timeZone;
  let format = formatters.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(`en-u-ca-${calendar}-nu-latn`, {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
    formatters.set(key, format);
  }
  return format;
}

function fieldsOf(instant: number, calendar: 'persian' | 'gregory', timeZone: string) {
  const parts = formatter(calendar, timeZone).formatToParts(instant);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  };
}

/** The Jalali calendar date and wall time of an instant in a time zone (default Tehran). */
export function jalaliOf(date: Date, timeZone = TEHRAN): JalaliDateTime {
  return fieldsOf(date.getTime(), 'persian', timeZone);
}

/** Milliseconds the zone's wall clock is ahead of UTC at this instant. */
function offsetAt(instant: number, timeZone: string): number {
  const wall = fieldsOf(instant, 'gregory', timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - (instant - (((instant % 1000) + 1000) % 1000));
}

const nowruzCache = new Map<number, number>();
/** UTC midnight of the Gregorian day that is 1 Farvardin of `year`. */
function nowruz(year: number): number {
  const cached = nowruzCache.get(year);
  if (cached !== undefined) return cached;
  for (let day = 19; day <= 22; day++) {
    const candidate = Date.UTC(year + 621, 2, day);
    const jalali = fieldsOf(candidate, 'persian', 'UTC');
    if (jalali.year === year && jalali.month === 1 && jalali.day === 1) {
      nowruzCache.set(year, candidate);
      return candidate;
    }
  }
  throw new RangeError(`no Nowruz found for ${year}`);
}

/** UTC midnight of the Gregorian day for a Jalali date; RangeError for dates like 1402/12/30. */
export function gregorianMidnight(date: JalaliDate): number {
  if (!Number.isInteger(date.month) || date.month < 1 || date.month > 12)
    throw new RangeError('invalid Jalali month');
  if (!Number.isInteger(date.day) || date.day < 1 || date.day > 31)
    throw new RangeError('invalid Jalali day');
  const dayOfYear =
    (date.month <= 6 ? (date.month - 1) * 31 : 186 + (date.month - 7) * 30) + date.day - 1;
  const midnight = nowruz(date.year) + dayOfYear * DAY;
  const check = fieldsOf(midnight, 'persian', 'UTC');
  if (check.year !== date.year || check.month !== date.month || check.day !== date.day)
    throw new RangeError(`invalid Jalali date ${date.year}/${date.month}/${date.day}`);
  return midnight;
}

export function isValidJalali(date: JalaliDate): boolean {
  try {
    gregorianMidnight(date);
    return true;
  } catch {
    return false;
  }
}

export function daysInJalaliMonth(year: number, month: number): number {
  if (month <= 6) return 31;
  if (month <= 11) return 30;
  return isValidJalali({ year, month: 12, day: 30 }) ? 30 : 29;
}

/** The UTC instant of a Jalali wall time in a time zone (default Tehran). */
export function fromJalali(date: JalaliDate & Partial<JalaliDateTime>, timeZone = TEHRAN): Date {
  const clock = ((date.hour ?? 0) * 60 + (date.minute ?? 0)) * 60 + (date.second ?? 0);
  const wall = gregorianMidnight(date) + clock * 1000;
  const before = offsetAt(wall - DAY / 2, timeZone);
  const after = offsetAt(wall + DAY / 2, timeZone);
  const valid = [wall - before, wall - after].filter(
    (instant) => instant + offsetAt(instant, timeZone) === wall,
  );
  // Several: repeated hour → earlier. None: skipped hour → shift forward by the jump.
  return new Date(valid.length ? Math.min(...valid) : wall - before);
}
