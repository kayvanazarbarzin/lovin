// SLA due instants on the tenant's working calendar (E09.F2, T-121). An SLA counts working time
// only: inside [day_start, day_end) in the tenant's time zone, on work-week days that are not
// holidays. Holidays = Iran's official holidays fixed in the solar calendar (below) plus the
// calendar's own dates — the lunar holidays move every year, so an admin enters them.
// `PnD` means n whole working days (n × the working-day length); hours/minutes are working time.
import { fromJalali, gregorianMidnight, jalaliOf, type JalaliDate } from '@lavin/i18n';

export interface WorkCalendar {
  timeZone: string;
  /** 0 = Sunday … 6 = Saturday. */
  workWeek: number[];
  /** Wall times `HH:MM[:SS]`. */
  dayStart: string;
  dayEnd: string;
  /** Extra holidays as Gregorian dates `YYYY-MM-DD` (the tenant's local day). */
  holidays: string[];
  /** Iran's official solar-calendar holidays are days off (off for round-the-clock teams). */
  officialHolidays: boolean;
}

/** No calendar row: Saturday–Wednesday 08:00–17:00 Tehran (the `orgs.work_calendar` defaults). */
export const DEFAULT_CALENDAR: WorkCalendar = {
  timeZone: 'Asia/Tehran',
  workWeek: [6, 0, 1, 2, 3],
  dayStart: '08:00',
  dayEnd: '17:00',
  holidays: [],
  officialHolidays: true,
};

/** Jalali month/day: Nowruz 1–4, Islamic Republic Day, Sizdah Bedar, 14–15 Khordad, 22 Bahman, 29 Esfand. */
const SOLAR_HOLIDAYS = new Set([
  '1/1',
  '1/2',
  '1/3',
  '1/4',
  '1/12',
  '1/13',
  '3/14',
  '3/15',
  '11/22',
  '12/29',
]);
const DAY = 86_400_000;
const MAX_DAYS = 3_660;
const WORK_DURATION = /^P(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

function clock(value: string) {
  const [hour = 0, minute = 0, second = 0] = value.split(':').map(Number);
  return { hour, minute, second };
}

function seconds(value: string) {
  const { hour, minute, second } = clock(value);
  return (hour * 60 + minute) * 60 + second;
}

/** Working time in ms of an ISO-8601 duration (`PT4H`, `P1DT2H`); RangeError otherwise. */
export function workDuration(duration: string, calendar: WorkCalendar): number {
  const match = WORK_DURATION.exec(duration);
  if (!match || duration === 'P') throw new RangeError(`invalid SLA duration ${duration}`);
  const [days, hours, minutes, secs] = match.slice(1).map((part) => Number(part ?? 0));
  const dayMs = (seconds(calendar.dayEnd) - seconds(calendar.dayStart)) * 1000;
  return (days ?? 0) * dayMs + (((hours ?? 0) * 60 + (minutes ?? 0)) * 60 + (secs ?? 0)) * 1000;
}

function isoDate(midnight: number) {
  return new Date(midnight).toISOString().slice(0, 10);
}

/** The working hours of a local day as UTC instants, or null for a day off. */
function workingWindow(day: JalaliDate, calendar: WorkCalendar): [number, number] | null {
  const midnight = gregorianMidnight(day);
  const weekday = new Date(midnight).getUTCDay();
  if (!calendar.workWeek.includes(weekday)) return null;
  if (calendar.officialHolidays && SOLAR_HOLIDAYS.has(`${day.month}/${day.day}`)) return null;
  if (calendar.holidays.includes(isoDate(midnight))) return null;
  const open = fromJalali({ ...day, ...clock(calendar.dayStart) }, calendar.timeZone);
  const close = fromJalali({ ...day, ...clock(calendar.dayEnd) }, calendar.timeZone);
  return [open.getTime(), close.getTime()];
}

function nextDay(day: JalaliDate): JalaliDate {
  const { year, month, day: date } = jalaliOf(new Date(gregorianMidnight(day) + DAY), 'UTC');
  return { year, month, day: date };
}

/** The instant `duration` of working time after `start` on `calendar`. */
export function businessDueAt(start: Date, duration: string, calendar: WorkCalendar): Date {
  if (seconds(calendar.dayEnd) <= seconds(calendar.dayStart) || !calendar.workWeek.length)
    throw new RangeError('the working calendar has no working hours');
  let remaining = workDuration(duration, calendar);
  const local = jalaliOf(start, calendar.timeZone);
  let day: JalaliDate = { year: local.year, month: local.month, day: local.day };
  for (let count = 0; count < MAX_DAYS; count++) {
    const window = workingWindow(day, calendar);
    if (window) {
      const from = Math.max(start.getTime(), window[0]);
      const available = window[1] - from;
      if (available > 0 && remaining <= available) return new Date(from + remaining);
      if (available > 0) remaining -= available;
    }
    day = nextDay(day);
  }
  throw new RangeError('no working time within ten years');
}
