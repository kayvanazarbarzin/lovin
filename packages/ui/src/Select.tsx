'use client';
// The browser's own list (T-626): it opens at once, while a drawn one locked the whole page first.
import { direction, type Locale } from '@lavin/i18n';
import { useId } from 'react';
import { cx, FOCUS } from './cx.ts';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  label: string;
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  name?: string;
  disabled?: boolean;
  /** Overrides the direction of `locale` (default Persian, RTL). */
  dir?: 'rtl' | 'ltr';
  locale?: Locale;
}

export function Select({ label, options, placeholder, onValueChange, ...props }: SelectProps) {
  const { dir, locale = 'fa', ...field } = props;
  const id = useId();
  const current = field.value ?? field.defaultValue ?? '';
  const known = options.some((option) => option.value === current);
  return (
    <div className="flex max-w-full flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <select
        id={id}
        dir={dir ?? direction(locale)}
        {...field}
        {...(field.value === undefined ? { defaultValue: current } : {})}
        onChange={(event) => onValueChange?.(event.target.value)}
        // As wide as the chosen option, not the longest one: a toolbar keeps its rows.
        className={cx(
          'field-sizing-content h-10 rounded-control border border-line bg-surface px-3 text-sm text-ink',
          FOCUS,
        )}
      >
        {/* Without it the browser shows the first option for a value that is none of them. */}
        {known ? null : (
          <option value={current} disabled hidden>
            {placeholder}
          </option>
        )}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
