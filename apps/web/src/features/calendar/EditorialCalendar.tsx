'use client';
// Shared Jalali calendar (T-323, PRD MKT-004/CNT-010): toolbar (previous/today/next and the day,
// week, month and kanban views as links), the grid with drag-to-reschedule, and approved content
// still without a time, which is scheduled by dropping it on a day. Moves go to the item's owner
// API; the server decides scope, freeze window and approval.
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  formatJalaliMonth,
  fromJalali,
  TEHRAN,
  type JalaliDate,
  type Translate,
} from '@lavin/i18n';
import type { CalendarDay } from '@lavin/ui';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { CalendarChip } from './CalendarChip.tsx';
import { CalendarGrid } from './CalendarGrid.tsx';
import { EditorialKanban } from './EditorialKanban.tsx';
import {
  dayLabel,
  daysOf,
  hrefOf,
  MODES,
  stepAnchor,
  todayOf,
  type CalendarData,
  type CalendarItem,
  type CalendarMode,
} from './calendar-model.ts';
import { useCalendarMove, type Message } from './useCalendarMove.ts';

export interface EditorialCalendarProps {
  mode: CalendarMode;
  anchor: JalaliDate;
  /** Server time of the render (ISO), so "today" matches the fetched range. */
  now: string;
  data: CalendarData;
}

function Toolbar({ mode, anchor, now }: Omit<EditorialCalendarProps, 'data'>) {
  const t = useT();
  const locale = useLocale();
  const links = [
    [stepAnchor(mode, anchor, -1), 'calendar.previous'],
    [todayOf(new Date(now)), 'calendar.today'],
    [stepAnchor(mode, anchor, 1), 'calendar.next'],
  ] as const;
  const month = formatJalaliMonth(fromJalali({ ...anchor, day: 1 }, TEHRAN), { locale });
  const link = 'rounded-control border border-line px-2 py-1 text-sm';
  return (
    <div className="flex flex-wrap items-center gap-2">
      {links.map(([date, key]) => (
        <a key={key} href={hrefOf(mode, date)} className={link}>
          {t(key)}
        </a>
      ))}
      <h2 className="mx-2 text-base font-semibold" data-testid="calendar-month">
        {month}
      </h2>
      <nav aria-label={t('calendar.views')} className="ms-auto flex gap-1">
        {MODES.map((option) => (
          <a
            key={option}
            href={hrefOf(option, anchor)}
            aria-current={option === mode ? 'page' : undefined}
            className={`${link} ${option === mode ? 'bg-brand-600 text-white' : ''}`}
          >
            {t(option === 'kanban' ? 'calendar.kanban' : `calendar.${option}`)}
          </a>
        ))}
      </nav>
    </div>
  );
}

function MessageLine({ message }: { message: Message }) {
  return (
    <p
      role={message?.tone === 'error' ? 'alert' : 'status'}
      data-testid="calendar-message"
      className={`min-h-6 text-sm ${message?.tone === 'error' ? 'text-danger-600' : 'text-success-600'}`}
    >
      {message?.text}
    </p>
  );
}

function Unscheduled({ items, busy }: { items: CalendarItem[]; busy: boolean }) {
  const t = useT();
  return (
    <section
      aria-labelledby="unscheduled"
      className="flex flex-col gap-1"
      data-testid="unscheduled"
    >
      <h2 id="unscheduled" className="text-base font-semibold">
        {t('calendar.unscheduled')}
      </h2>
      <p className="text-sm text-muted">{t('calendar.unscheduledHint')}</p>
      {items.length === 0 ? (
        <p className="text-sm">{t('calendar.unscheduledEmpty')}</p>
      ) : (
        <ul className="flex max-w-md flex-col gap-1">
          {items.map((item) => (
            <CalendarChip key={item.id} item={item} busy={busy} />
          ))}
        </ul>
      )}
    </section>
  );
}

type Dragged = { item?: CalendarItem; day?: CalendarDay } | undefined;

function announcements(t: Translate, locale: 'fa' | 'en'): Announcements {
  const title = (data: Dragged) => data?.item?.title ?? '';
  const day = (data: Dragged) => (data?.day ? dayLabel(data.day, locale) : '');
  return {
    onDragStart: ({ active }) => t('calendar.dnd.picked', { title: title(active.data.current) }),
    onDragOver: ({ active, over }) =>
      t('calendar.dnd.over', { title: title(active.data.current), date: day(over?.data.current) }),
    onDragEnd: ({ active, over }) =>
      t('calendar.dnd.dropped', {
        title: title(active.data.current),
        date: day(over?.data.current),
      }),
    onDragCancel: ({ active }) =>
      t('calendar.dnd.cancelled', { title: title(active.data.current) }),
  };
}

export function EditorialCalendar(props: EditorialCalendarProps) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  const { busy, message, move } = useCalendarMove();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const item = (active.data.current as Dragged)?.item;
    const day = (over?.data.current as Dragged)?.day;
    if (item && day) void move(item, day);
  };
  const weeks = daysOf(props.mode, props.anchor, new Date(props.now), weekStart);
  return (
    <div className="flex flex-col gap-3">
      <Toolbar mode={props.mode} anchor={props.anchor} now={props.now} />
      <MessageLine message={message} />
      {props.mode === 'kanban' ? (
        <EditorialKanban data={props.data} />
      ) : (
        <DndContext
          sensors={sensors}
          onDragEnd={onDragEnd}
          accessibility={{
            announcements: announcements(t, locale),
            screenReaderInstructions: { draggable: t('calendar.dnd.instructions') },
          }}
        >
          <CalendarGrid weeks={weeks} items={props.data.items} busy={busy} />
          <Unscheduled items={props.data.unscheduled} busy={busy} />
        </DndContext>
      )}
    </div>
  );
}
