// Shared Jalali calendar (T-323, PRD MKT-004/CNT-010): view and anchor from the URL, the days shown,
// the API range they cover, and the new time of a dropped item (same Tehran time of day on the
// target day; 10:00 for content not scheduled yet). Pure, so the page and the client agree.
import { fromJalali, jalaliOf, TEHRAN, type JalaliDate, type Locale } from '@lavin/i18n';
import {
  calendarDay,
  monthGrid,
  parseJalaliInput,
  shift,
  weekDays,
  type CalendarDay,
  type WeekStart,
} from '@lavin/ui';

export const MODES = ['month', 'week', 'day', 'kanban'] as const;
export type CalendarMode = (typeof MODES)[number];

export interface CalendarItem {
  kind: 'touchpoint' | 'content';
  id: string;
  title: string;
  starts_at: string | null;
  status: string;
  version: number;
  editable: boolean;
  campaign: { id: string; name: string } | null;
  channel: string | null;
  format: string | null;
  draft_id: string | null;
}
export interface CalendarData {
  items: CalendarItem[];
  unscheduled: CalendarItem[];
}

/** Stages of the editorial kanban, in order; each item sits in the column of its status. */
export const KANBAN_COLUMNS = [
  'planned',
  'in_approval',
  'approved',
  'scheduled',
  'running',
  'published',
  'exported',
  'done',
  'cancelled',
] as const;

export const readMode = (value: unknown): CalendarMode =>
  MODES.find((mode) => mode === value) ?? 'month';

export function todayOf(now: Date, timeZone = TEHRAN): JalaliDate {
  const { year, month, day } = jalaliOf(now, timeZone);
  return { year, month, day };
}

/** `?date=1405-12-29` (Jalali), else today. */
export function readAnchor(value: unknown, now: Date): JalaliDate {
  return (typeof value === 'string' && parseJalaliInput(value)) || todayOf(now);
}

export const anchorParam = (date: JalaliDate) =>
  `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;

/** Weeks of days shown by the mode (the kanban covers the anchor's month). */
export function daysOf(
  mode: CalendarMode,
  anchor: JalaliDate,
  now: Date,
  weekStart: WeekStart = 'saturday',
): CalendarDay[][] {
  const options = { timeZone: TEHRAN, weekStart, today: now };
  if (mode === 'week') return [weekDays(anchor, options)];
  if (mode === 'day') return [[calendarDay(anchor, options)]];
  return monthGrid(anchor, options);
}

/** [from, to) of the API call: the first shown day's start to the last one's end. */
export function rangeOf(weeks: CalendarDay[][]) {
  const days = weeks.flat();
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) throw new Error('calendar without days');
  return { from: first.start, to: last.end };
}

export function stepAnchor(mode: CalendarMode, anchor: JalaliDate, step: -1 | 1): JalaliDate {
  return shift(anchor, mode === 'kanban' ? 'month' : mode, step);
}

export const hrefOf = (mode: CalendarMode, anchor: JalaliDate) =>
  `/calendar?view=${mode}&date=${anchorParam(anchor)}`;

export function itemsOn(day: CalendarDay, items: CalendarItem[]) {
  return items.filter((item) => {
    if (!item.starts_at) return false;
    const at = new Date(item.starts_at);
    return at >= day.start && at < day.end;
  });
}

const UNSCHEDULED_HOUR = 10;

/** The dropped item's new instant: its Tehran time of day on the target day. */
export function movedTime(startsAt: string | null, day: CalendarDay): Date {
  const time = startsAt ? jalaliOf(new Date(startsAt), TEHRAN) : null;
  return fromJalali(
    {
      ...day.date,
      hour: time?.hour ?? UNSCHEDULED_HOUR,
      minute: time?.minute ?? 0,
      second: time?.second ?? 0,
    },
    TEHRAN,
  );
}

export function kanbanColumns(data: CalendarData) {
  const all = [...data.items, ...data.unscheduled];
  return KANBAN_COLUMNS.map((status) => ({
    status,
    items: all.filter((item) => item.status === status),
  }));
}

const tag = (locale: Locale) => (locale === 'fa' ? 'fa-IR-u-ca-persian' : 'en-u-ca-persian');

/** Full Jalali date of a day, e.g. "۱ فروردین ۱۴۰۶" (Persian calendar in both languages). */
export function dayLabel(day: CalendarDay, locale: Locale) {
  const format = { timeZone: TEHRAN, year: 'numeric', month: 'long', day: 'numeric' } as const;
  return new Intl.DateTimeFormat(tag(locale), format).format(day.start);
}

export function weekdayLabel(day: CalendarDay, locale: Locale) {
  return new Intl.DateTimeFormat(tag(locale), { timeZone: TEHRAN, weekday: 'short' }).format(
    day.start,
  );
}

/** Tehran wall time, e.g. "۰۹:۳۰". */
export function timeLabel(iso: string, locale: Locale) {
  const format = {
    timeZone: TEHRAN,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  } as const;
  return new Intl.DateTimeFormat(locale === 'fa' ? 'fa-IR' : 'en-US', format).format(new Date(iso));
}
