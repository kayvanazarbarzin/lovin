'use client';
import { direction, type Locale } from '@lavin/i18n';
import * as RadixTabs from '@radix-ui/react-tabs';
import type { ReactNode } from 'react';
import { cx, FOCUS } from './cx.ts';

export interface TabItem {
  value: string;
  label: string;
  content: ReactNode;
}

export interface TabsProps {
  /** Accessible name of the tab list. */
  label: string;
  tabs: TabItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  locale?: Locale;
}

export function Tabs({ label, tabs, locale = 'fa', defaultValue, ...state }: TabsProps) {
  return (
    <RadixTabs.Root
      dir={direction(locale)}
      defaultValue={defaultValue ?? tabs[0]?.value}
      {...state}
    >
      <RadixTabs.List
        aria-label={label}
        className="flex gap-1 overflow-x-auto border-b border-line"
      >
        {tabs.map((tab) => (
          <RadixTabs.Trigger
            key={tab.value}
            value={tab.value}
            className={cx(
              '-mb-px border-b-2 border-transparent px-4 py-2 text-sm whitespace-nowrap text-muted hover:text-ink',
              'data-[state=active]:border-brand-600 data-[state=active]:text-ink',
              FOCUS,
            )}
          >
            {tab.label}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {tabs.map((tab) => (
        <RadixTabs.Content key={tab.value} value={tab.value} className={cx('pt-4', FOCUS)}>
          {tab.content}
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  );
}
