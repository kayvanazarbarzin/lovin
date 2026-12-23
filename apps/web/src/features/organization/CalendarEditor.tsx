'use client';
// One work calendar (T-348): name, zone, working days in the tenant's week order, working hours,
// the official-holidays switch and other (lunar) holidays picked in Jalali. Saving sends the whole
// calendar as its next version; a stale version is refused.
import { formatDate } from '@lavin/i18n';
import { Button, Input, JalaliDatePicker, type WeekStart } from '@lavin/ui';
import { useState, type FormEvent } from 'react';
import { saveCalendar } from '../../app/(app)/admin/organization/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { ActionStatus } from '../users/ActionStatus.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';
import {
  NEW_CALENDAR,
  WEEKDAY,
  weekOrder,
  type CalendarInput,
  type WorkCalendar,
} from './model.ts';
import { useChange } from './useChange.ts';

type Set = (patch: Partial<CalendarInput>) => void;

/** The zone typed so far when the browser knows it, else the fallback. */
function knownZone(zone: string | null, fallback: string) {
  if (!zone) return fallback;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return fallback;
  }
}

/** The local date (`YYYY-MM-DD`) of an instant in the zone. */
const localDay = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));

function WorkWeek(props: { days: number[]; weekStart: WeekStart; set: Set }) {
  const t = useT();
  const toggle = (day: number) =>
    props.set({
      work_week: props.days.includes(day)
        ? props.days.filter((item) => item !== day)
        : [...props.days, day],
    });
  return (
    <fieldset className="flex flex-wrap gap-3">
      <legend className="text-sm font-medium">{t('organization.workWeek')}</legend>
      {weekOrder(props.weekStart).map((day) => (
        <label key={day} className="flex items-center gap-1 text-sm">
          <input type="checkbox" checked={props.days.includes(day)} onChange={() => toggle(day)} />
          {t(WEEKDAY[day] ?? 'organization.weekday.6')}
        </label>
      ))}
    </fieldset>
  );
}

function HolidayList({ days, set }: { days: string[]; set: Set }) {
  const t = useT();
  const locale = useLocale();
  const shown = (day: string) =>
    formatDate(new Date(`${day}T12:00:00Z`), { locale, timeZone: 'UTC' });
  if (days.length === 0)
    return <p className="text-sm text-muted">{t('organization.noHolidays')}</p>;
  return (
    <ul className="flex flex-wrap gap-2">
      {days.map((day) => (
        <li key={day}>
          <Button
            size="sm"
            variant="secondary"
            aria-label={t('organization.holidayRemove', { date: shown(day) })}
            onClick={() => set({ holidays: days.filter((item) => item !== day) })}
          >
            {shown(day)} <span aria-hidden>×</span>
          </Button>
        </li>
      ))}
    </ul>
  );
}

function Holidays(props: { days: string[]; timeZone: string; weekStart: WeekStart; set: Set }) {
  const t = useT();
  const locale = useLocale();
  const [picked, setPicked] = useState('');
  const add = () => {
    const day = localDay(picked, props.timeZone);
    if (!props.days.includes(day)) props.set({ holidays: [...props.days, day].sort() });
    setPicked('');
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t('organization.holidays')}</legend>
      <HolidayList days={props.days} set={props.set} />
      <div className="flex items-end gap-2">
        <JalaliDatePicker
          label={t('organization.holidayDate')}
          value={picked}
          onChange={(value) => setPicked(value ?? '')}
          timeZone={props.timeZone}
          weekStart={props.weekStart}
          locale={locale}
        />
        <Button size="sm" variant="secondary" disabled={!picked} onClick={add}>
          {t('organization.holidayAdd')}
        </Button>
      </div>
    </fieldset>
  );
}

function Hours({ form, set }: { form: CalendarInput; set: Set }) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-3">
      <Input
        label={t('organization.dayStart')}
        type="time"
        required
        value={form.day_start}
        onChange={(event) => set({ day_start: event.target.value })}
      />
      <Input
        label={t('organization.dayEnd')}
        type="time"
        required
        value={form.day_end}
        onChange={(event) => set({ day_end: event.target.value })}
      />
    </div>
  );
}

function OfficialHolidays({ checked, set }: { checked: boolean; set: Set }) {
  const t = useT();
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => set({ official_holidays: event.target.checked })}
      />
      {t('organization.officialHolidays')}
    </label>
  );
}

function CalendarFields(props: {
  form: CalendarInput;
  set: Set;
  zone: string;
  weekStart: WeekStart;
}) {
  const t = useT();
  const { form, set, zone, weekStart } = props;
  return (
    <>
      <Input
        label={t('organization.name')}
        required
        maxLength={100}
        value={form.name}
        onChange={(event) => set({ name: event.target.value })}
      />
      <Input
        label={t('organization.timeZone', { zone })}
        dir="ltr"
        maxLength={64}
        value={form.time_zone ?? ''}
        onChange={(event) => set({ time_zone: event.target.value || null })}
      />
      <WorkWeek days={form.work_week} weekStart={weekStart} set={set} />
      <Hours form={form} set={set} />
      <OfficialHolidays checked={form.official_holidays} set={set} />
      <Holidays
        days={form.holidays}
        timeZone={knownZone(form.time_zone, zone)}
        weekStart={weekStart}
        set={set}
      />
    </>
  );
}

export function CalendarEditor(props: {
  calendar: WorkCalendar | null;
  zone: string;
  weekStart: WeekStart;
  canEdit: boolean;
}) {
  const t = useT();
  const { calendar } = props;
  const [form, setForm] = useState<CalendarInput>(calendar ?? NEW_CALENDAR);
  const markSaved = useUnsavedValue(form);
  const { busy, run, message } = useChange();
  const set: Set = (patch) => setForm({ ...form, ...patch });
  const save = (event: FormEvent) => {
    event.preventDefault();
    const change = () => saveCalendar(calendar?.id ?? null, calendar?.version ?? 0, form);
    const reset = () => (calendar ? markSaved() : setForm(NEW_CALENDAR));
    run(change, 'organization.done.saved', reset);
  };
  const title = calendar
    ? `${calendar.name} · ${t('organization.version', { version: calendar.version })}`
    : t('organization.newCalendar');
  return (
    <form
      onSubmit={save}
      aria-label={title}
      className="rounded-control border border-line bg-surface p-4"
    >
      <fieldset disabled={!props.canEdit || busy} className="flex flex-col gap-3">
        <legend className="font-semibold">{title}</legend>
        <CalendarFields form={form} set={set} zone={props.zone} weekStart={props.weekStart} />
        {props.canEdit ? (
          <div>
            <Button type="submit">{t('organization.saveCalendar')}</Button>
          </div>
        ) : null}
      </fieldset>
      <ActionStatus message={message} />
    </form>
  );
}
