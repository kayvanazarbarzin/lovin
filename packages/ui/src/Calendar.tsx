'use client';
import {
  direction,
  formatJalaliMonth,
  formatNumber,
  fromJalali,
  jalaliOf,
  t,
  TEHRAN,
  type JalaliDate,
  type Locale,
} from '@lavin/i18n';
import { useState } from 'react';
import { Bidi } from './Bidi.tsx';
import { Button } from './Button.tsx';
import {
  calendarDay,
  eventsOn,
  monthGrid,
  shift,
  weekDays,
  type CalendarDay,
  type CalendarEvent,
  type CalendarView,
  type WeekStart,
} from './calendar-model.ts';
import { cx } from './cx.ts';

export interface CalendarProps {
  events: CalendarEvent[];
  /** Jalali date shown first. */
  anchor: JalaliDate;
  view?: CalendarView;
  timeZone?: string;
  weekStart?: WeekStart;
  today?: Date;
  locale?: Locale;
}

function todayIn(timeZone: string, today = new Date()): JalaliDate {
  const { year, month, day } = jalaliOf(today, timeZone);
  return { year, month, day };
}

const tag = (locale: Locale) => (locale === 'fa' ? 'fa-IR-u-ca-persian' : 'en-u-ca-persian');

function EventItem({
  event,
  timeZone,
  locale,
}: {
  event: CalendarEvent;
  timeZone: string;
  locale: Locale;
}) {
  const time = new Intl.DateTimeFormat(tag(locale), {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(event.start);
  return (
    <li className="truncate rounded bg-subtle px-1 text-xs">
      <time dateTime={event.start.toISOString()}>{time}</time> <Bidi>{event.title}</Bidi>
    </li>
  );
}

function DayCell(props: {
  day: CalendarDay;
  events: CalendarEvent[];
  timeZone: string;
  locale: Locale;
}) {
  const { day, events, timeZone, locale } = props;
  return (
    <td
      className={cx(
        'h-24 border border-line p-1 align-top',
        !day.inMonth && 'bg-subtle text-muted',
      )}
      aria-current={day.isToday ? 'date' : undefined}
    >
      <div className={cx('mb-1 text-sm', day.isToday && 'font-bold text-brand-600')}>
        {formatNumber(day.date.day, locale)}
      </div>
      <ul className="flex flex-col gap-0.5">
        {eventsOn(day, events).map((event) => (
          <EventItem key={event.id} event={event} timeZone={timeZone} locale={locale} />
        ))}
      </ul>
    </td>
  );
}

function Grid(props: {
  weeks: CalendarDay[][];
  events: CalendarEvent[];
  timeZone: string;
  locale: Locale;
}) {
  const weekday = new Intl.DateTimeFormat(tag(props.locale), {
    weekday: 'short',
    timeZone: props.timeZone,
  });
  return (
    <table className="w-full table-fixed border-collapse bg-surface">
      <thead>
        <tr>
          {(props.weeks[0] ?? []).map((day) => (
            <th
              key={day.start.toISOString()}
              scope="col"
              className="py-1 text-xs font-medium text-muted"
            >
              {weekday.format(day.start)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.weeks.map((week) => (
          <tr key={week[0]?.start.toISOString()}>
            {week.map((day) => (
              <DayCell key={day.start.toISOString()} day={day} {...props} />
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface ToolbarProps {
  title: string;
  view: CalendarView;
  locale: Locale;
  onStep: (step: -1 | 0 | 1) => void;
  onView: (view: CalendarView) => void;
}

function Toolbar({ title, view, locale, onStep, onView }: ToolbarProps) {
  const nav = [
    [-1, 'calendar.previous'],
    [0, 'calendar.today'],
    [1, 'calendar.next'],
  ] as const;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {nav.map(([step, key]) => (
        <Button key={key} variant="secondary" size="sm" onClick={() => onStep(step)}>
          {t(key, {}, locale)}
        </Button>
      ))}
      <h2 className="mx-2 text-base font-semibold">{title}</h2>
      <div role="group" className="ms-auto flex gap-1">
        {(['day', 'week', 'month'] as const).map((option) => (
          <Button
            key={option}
            size="sm"
            variant={option === view ? 'primary' : 'ghost'}
            aria-pressed={option === view}
            onClick={() => onView(option)}
          >
            {t(`calendar.${option}`, {}, locale)}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** Jalali calendar with day, week and month views over UTC events. */
export function Calendar({ events, locale = 'fa', timeZone = TEHRAN, ...props }: CalendarProps) {
  const [view, setView] = useState<CalendarView>(props.view ?? 'month');
  const [anchor, setAnchor] = useState<JalaliDate>(props.anchor);
  const options = {
    timeZone,
    weekStart: props.weekStart ?? 'saturday',
    ...(props.today ? { today: props.today } : {}),
  };
  const weeks =
    view === 'month'
      ? monthGrid(anchor, options)
      : [view === 'week' ? weekDays(anchor, options) : [calendarDay(anchor, options)]];
  const firstOfMonth = fromJalali({ ...anchor, day: 1 }, timeZone);
  const month = formatJalaliMonth(firstOfMonth, { locale, timeZone });
  const title = view === 'month' ? month : `${formatNumber(anchor.day, locale)} ${month}`;
  const onStep = (step: -1 | 0 | 1) =>
    setAnchor(step === 0 ? todayIn(timeZone, props.today) : shift(anchor, view, step));
  return (
    <section dir={direction(locale)} aria-label={title} className="flex flex-col gap-2">
      <Toolbar title={title} view={view} locale={locale} onStep={onStep} onView={setView} />
      <Grid weeks={weeks} events={events} timeZone={timeZone} locale={locale} />
    </section>
  );
}
