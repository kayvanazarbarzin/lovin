// Calendar arithmetic on Jalali dates (pure, no React). Each day is the half-open UTC interval
// [start, end) of its local midnights in the given zone, so events stored in UTC land on the
// Jalali day the user sees.
import {
  daysInJalaliMonth,
  fromJalali,
  gregorianMidnight,
  isValidJalali,
  jalaliOf,
  normalizePersian,
  TEHRAN,
  type JalaliDate,
} from '@lavin/i18n';

const DAY = 86_400_000;
export type CalendarView = 'day' | 'week' | 'month';
export type WeekStart = 'saturday' | 'sunday' | 'monday';
const WEEKDAY: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

export interface CalendarEvent {
  id: string;
  title: string;
  start: Date;
  end: Date;
}

export interface CalendarDay {
  date: JalaliDate;
  start: Date;
  end: Date;
  inMonth: boolean;
  isToday: boolean;
}

export interface CalendarOptions {
  timeZone?: string;
  weekStart?: WeekStart;
  today?: Date;
}

/** Calendar-day arithmetic, independent of time zones. */
export function addDays(date: JalaliDate, days: number): JalaliDate {
  const { year, month, day } = jalaliOf(new Date(gregorianMidnight(date) + days * DAY), 'UTC');
  return { year, month, day };
}

export function addMonths(date: JalaliDate, months: number): JalaliDate {
  const index = date.year * 12 + (date.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return { year, month, day: Math.min(date.day, daysInJalaliMonth(year, month)) };
}

const same = (a: JalaliDate, b: JalaliDate) =>
  a.year === b.year && a.month === b.month && a.day === b.day;

function dayOf(date: JalaliDate, month: number, options: CalendarOptions): CalendarDay {
  const timeZone = options.timeZone ?? TEHRAN;
  const today = jalaliOf(options.today ?? new Date(), timeZone);
  return {
    date,
    start: fromJalali(date, timeZone),
    end: fromJalali(addDays(date, 1), timeZone),
    inMonth: date.month === month,
    isToday: same(date, today),
  };
}

function firstOfWeek(date: JalaliDate, weekStart: WeekStart): JalaliDate {
  const weekday = new Date(gregorianMidnight(date)).getUTCDay();
  return addDays(date, -((weekday - WEEKDAY[weekStart] + 7) % 7));
}

/** One day, for the day view. */
export function calendarDay(date: JalaliDate, options: CalendarOptions = {}): CalendarDay {
  return dayOf(date, date.month, options);
}

/** The week containing `anchor`; `inMonth` is relative to `month` (default the anchor's). */
export function weekDays(
  anchor: JalaliDate,
  options: CalendarOptions = {},
  month = anchor.month,
): CalendarDay[] {
  const first = firstOfWeek(anchor, options.weekStart ?? 'saturday');
  return Array.from({ length: 7 }, (_, index) => dayOf(addDays(first, index), month, options));
}

/** Whole weeks covering the anchor's month. */
export function monthGrid(anchor: JalaliDate, options: CalendarOptions = {}): CalendarDay[][] {
  const first = { year: anchor.year, month: anchor.month, day: 1 };
  const last = { ...first, day: daysInJalaliMonth(anchor.year, anchor.month) };
  const weeks: CalendarDay[][] = [];
  for (let start = first; ; start = addDays(start, 7)) {
    const week = weekDays(start, options, anchor.month);
    weeks.push(week);
    if (week.some((day) => same(day.date, last))) return weeks;
  }
}

export function eventsOn(day: CalendarDay, events: CalendarEvent[]): CalendarEvent[] {
  return events
    .filter((event) => event.start < day.end && event.end > day.start)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Accepts `1403/01/15`, `۱۴۰۳-۱-۱۵` or `1403.1.15`; null when the date does not exist. */
export function parseJalaliInput(text: string): JalaliDate | null {
  const match = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/u.exec(normalizePersian(text));
  if (!match) return null;
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  return isValidJalali(date) ? date : null;
}

export function shift(anchor: JalaliDate, view: CalendarView, step: number): JalaliDate {
  if (view === 'month') return addMonths(anchor, step);
  return addDays(anchor, view === 'week' ? 7 * step : step);
}
