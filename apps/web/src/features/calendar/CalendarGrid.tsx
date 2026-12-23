'use client';
// Day, week or month grid (Jalali, weeks from Saturday, RTL by the page direction). Every day cell is
// a drop target for movable items; its full Jalali date is read out to screen readers.
import { useDroppable } from '@dnd-kit/core';
import { formatNumber } from '@lavin/i18n';
import type { CalendarDay } from '@lavin/ui';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { CalendarChip } from './CalendarChip.tsx';
import {
  anchorParam,
  dayLabel,
  itemsOn,
  weekdayLabel,
  type CalendarItem,
} from './calendar-model.ts';

interface DayProps {
  day: CalendarDay;
  items: CalendarItem[];
  busy: boolean;
}

function DayCell({ day, items, busy }: DayProps) {
  const locale = useLocale();
  const date = anchorParam(day.date);
  const { setNodeRef, isOver } = useDroppable({ id: `day:${date}`, data: { day } });
  const shown = itemsOn(day, items);
  return (
    <td
      ref={setNodeRef}
      data-testid="calendar-day"
      data-date={date}
      aria-current={day.isToday ? 'date' : undefined}
      className={[
        'h-28 border border-line p-1 align-top',
        day.inMonth ? 'bg-surface' : 'bg-subtle text-muted',
        isOver ? 'outline-2 outline-brand-600' : '',
      ].join(' ')}
    >
      <div className={`mb-1 text-sm ${day.isToday ? 'font-bold text-brand-700' : ''}`}>
        <span aria-hidden="true">{formatNumber(day.date.day, locale)}</span>
        <span className="sr-only">{dayLabel(day, locale)}</span>
      </div>
      <ul className="flex flex-col gap-1">
        {shown.map((item) => (
          <CalendarChip key={`${item.kind}:${item.id}`} item={item} busy={busy} />
        ))}
      </ul>
    </td>
  );
}

export function CalendarGrid(props: {
  weeks: CalendarDay[][];
  items: CalendarItem[];
  busy: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  return (
    <table className="w-full table-fixed border-collapse" data-testid="calendar-grid">
      <caption className="sr-only">{t('calendar.title')}</caption>
      <thead>
        <tr>
          {(props.weeks[0] ?? []).map((day) => (
            <th
              key={day.start.toISOString()}
              scope="col"
              className="py-1 text-xs font-medium text-muted"
            >
              {weekdayLabel(day, locale)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.weeks.map((week) => (
          <tr key={week[0]?.start.toISOString()}>
            {week.map((day) => (
              <DayCell
                key={day.start.toISOString()}
                day={day}
                items={props.items}
                busy={props.busy}
              />
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
