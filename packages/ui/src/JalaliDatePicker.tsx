'use client';
import {
  formatNumber,
  fromJalali,
  jalaliOf,
  t,
  TEHRAN,
  type JalaliDate,
  type Locale,
} from '@lavin/i18n';
import * as Popover from '@radix-ui/react-popover';
import { useId, useState } from 'react';
import { Button } from './Button.tsx';
import { parseJalaliInput, type WeekStart } from './calendar-model.ts';
import { cx, FOCUS } from './cx.ts';
import { MonthPanel } from './MonthPanel.tsx';

export interface JalaliDatePickerProps {
  label: string;
  /** ISO-8601 UTC instant (local midnight of the chosen day), or empty. */
  value?: string;
  onChange?: (value: string | null) => void;
  /** Form field name; the hidden input carries the ISO value sent to the API. */
  name?: string;
  timeZone?: string;
  weekStart?: WeekStart;
  locale?: Locale;
}

const pad = (value: number, locale: Locale) =>
  formatNumber(value, locale).padStart(2, locale === 'fa' ? '۰' : '0');

export function displayJalali(date: JalaliDate | null, locale: Locale): string {
  if (!date) return '';
  const year = String(date.year).replace(/\d/gu, (digit) => formatNumber(Number(digit), locale));
  return `${year}/${pad(date.month, locale)}/${pad(date.day, locale)}`;
}

function dateIn(instant: Date, timeZone: string): JalaliDate {
  const { year, month, day } = jalaliOf(instant, timeZone);
  return { year, month, day };
}

function useJalaliField(props: JalaliDatePickerProps, locale: Locale, timeZone: string) {
  const [selected, setSelected] = useState(() =>
    props.value ? dateIn(new Date(props.value), timeZone) : null,
  );
  const [text, setText] = useState(() => displayJalali(selected, locale));
  const [invalid, setInvalid] = useState(false);
  const choose = (date: JalaliDate | null) => {
    setSelected(date);
    setInvalid(false);
    setText(displayJalali(date, locale));
    props.onChange?.(date ? fromJalali(date, timeZone).toISOString() : null);
  };
  const commit = () => {
    if (!text.trim()) return choose(null);
    const parsed = parseJalaliInput(text);
    if (parsed) choose(parsed);
    else setInvalid(true);
  };
  return { selected, text, setText, invalid, choose, commit };
}

type Field = ReturnType<typeof useJalaliField>;

function DateInput({ id, field, errorId }: { id: string; field: Field; errorId: string }) {
  return (
    <input
      id={id}
      inputMode="numeric"
      autoComplete="off"
      placeholder="۱۴۰۳/۰۱/۱۵"
      value={field.text}
      onChange={(event) => field.setText(event.target.value)}
      onBlur={field.commit}
      aria-invalid={field.invalid || undefined}
      aria-describedby={field.invalid ? errorId : undefined}
      className={cx(
        'h-10 w-36 rounded-control border bg-surface px-3 text-ink',
        field.invalid ? 'border-danger-600' : 'border-line',
        FOCUS,
      )}
    />
  );
}

/** Jalali text entry plus a month grid; emits UTC ISO (frontend rules: send UTC to the API). */
export function JalaliDatePicker(props: JalaliDatePickerProps) {
  const { label, name, locale = 'fa', timeZone = TEHRAN, weekStart = 'saturday' } = props;
  const id = useId();
  const field = useJalaliField(props, locale, timeZone);
  const errorId = `${id}-error`;
  const iso = field.selected ? fromJalali(field.selected, timeZone).toISOString() : '';
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <div className="flex gap-2">
        <DateInput id={id} field={field} errorId={errorId} />
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button variant="secondary" aria-label={t('datepicker.open', {}, locale)}>
              <span aria-hidden>▦</span>
            </Button>
          </Popover.Trigger>
          <MonthPanel
            selected={field.selected}
            onChoose={field.choose}
            options={{ locale, timeZone, weekStart }}
          />
        </Popover.Root>
      </div>
      {field.invalid ? (
        <p id={errorId} role="alert" className="text-xs text-danger-600">
          {t('datepicker.invalid', {}, locale)}
        </p>
      ) : null}
      {name ? <input type="hidden" name={name} value={iso} /> : null}
    </div>
  );
}
