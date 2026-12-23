'use client';
import {
  formatDate,
  formatJalaliMonth,
  formatNumber,
  fromJalali,
  jalaliOf,
  t,
  type JalaliDate,
  type Locale,
} from '@lavin/i18n';
import * as Popover from '@radix-ui/react-popover';
import { useState } from 'react';
import { Button } from './Button.tsx';
import { addMonths, monthGrid, type CalendarDay, type WeekStart } from './calendar-model.ts';
import { cx, FOCUS } from './cx.ts';

interface PanelOptions {
  locale: Locale;
  timeZone: string;
  weekStart: WeekStart;
}

const same = (a: JalaliDate | null, b: JalaliDate) =>
  a !== null && a.year === b.year && a.month === b.month && a.day === b.day;

function DayButton(props: {
  day: CalendarDay;
  selected: boolean;
  onChoose: () => void;
  options: PanelOptions;
}) {
  const { day, options } = props;
  return (
    <Popover.Close asChild>
      <button
        type="button"
        aria-pressed={props.selected}
        aria-label={formatDate(day.start, { locale: options.locale, timeZone: options.timeZone })}
        onClick={props.onChoose}
        className={cx(
          'h-8 w-8 rounded text-sm hover:bg-subtle',
          !day.inMonth && 'text-muted',
          props.selected && 'bg-brand-600 text-white hover:bg-brand-700',
          FOCUS,
        )}
      >
        {formatNumber(day.date.day, options.locale)}
      </button>
    </Popover.Close>
  );
}

function MonthHeader(props: { title: string; locale: Locale; onStep: (delta: number) => void }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('calendar.previous', {}, props.locale)}
        onClick={() => props.onStep(-1)}
      >
        <span aria-hidden>‹</span>
      </Button>
      <span className="text-sm font-semibold">{props.title}</span>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('calendar.next', {}, props.locale)}
        onClick={() => props.onStep(1)}
      >
        <span aria-hidden>›</span>
      </Button>
    </div>
  );
}

/** Month grid inside the date picker's popover. */
export function MonthPanel(props: {
  selected: JalaliDate | null;
  onChoose: (date: JalaliDate) => void;
  options: PanelOptions;
}) {
  const { locale, timeZone } = props.options;
  const [month, setMonth] = useState<JalaliDate>(
    () => props.selected ?? jalaliOf(new Date(), timeZone),
  );
  const title = formatJalaliMonth(fromJalali({ ...month, day: 1 }, timeZone), { locale, timeZone });
  return (
    <Popover.Portal>
      <Popover.Content
        sideOffset={4}
        aria-label={title}
        className="z-50 rounded-control border border-line bg-surface p-3 shadow-lg"
      >
        <MonthHeader
          title={title}
          locale={locale}
          onStep={(delta) => setMonth(addMonths(month, delta))}
        />
        <div className="grid grid-cols-7 gap-1">
          {monthGrid(month, props.options)
            .flat()
            .map((day) => (
              <DayButton
                key={day.start.toISOString()}
                day={day}
                selected={same(props.selected, day.date)}
                onChoose={() => props.onChoose(day.date)}
                options={props.options}
              />
            ))}
        </div>
      </Popover.Content>
    </Popover.Portal>
  );
}
