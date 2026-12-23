'use client';
import { direction, type Locale } from '@lavin/i18n';
import * as RadixSelect from '@radix-ui/react-select';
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

function SelectOptions({ options }: { options: SelectOption[] }) {
  return (
    <RadixSelect.Portal>
      <RadixSelect.Content
        position="popper"
        sideOffset={4}
        className="z-50 min-w-(--radix-select-trigger-width) rounded-control border border-line bg-surface shadow-lg"
      >
        <RadixSelect.Viewport className="p-1">
          {options.map((option) => (
            <RadixSelect.Item
              key={option.value}
              value={option.value}
              className="cursor-pointer rounded px-3 py-2 text-sm text-ink outline-none data-highlighted:bg-brand-600 data-highlighted:text-white"
            >
              <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
            </RadixSelect.Item>
          ))}
        </RadixSelect.Viewport>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  );
}

export function Select({ label, options, placeholder, dir, locale = 'fa', ...root }: SelectProps) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-sm font-medium text-ink">
        {label}
      </span>
      <RadixSelect.Root dir={dir ?? direction(locale)} {...root}>
        <RadixSelect.Trigger
          aria-labelledby={labelId}
          className={cx(
            'inline-flex h-10 items-center justify-between gap-2 rounded-control border',
            'border-line bg-surface px-3 text-start text-sm text-ink hover:bg-subtle',
            FOCUS,
          )}
        >
          <RadixSelect.Value placeholder={placeholder} />
          <RadixSelect.Icon aria-hidden>▾</RadixSelect.Icon>
        </RadixSelect.Trigger>
        <SelectOptions options={options} />
      </RadixSelect.Root>
    </div>
  );
}
