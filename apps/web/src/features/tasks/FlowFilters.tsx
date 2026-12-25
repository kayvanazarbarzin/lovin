'use client';
// Board and days of the task flow report (T-613): a GET form, so the address holds the view.
import { Button, JalaliDatePicker } from '@lavin/ui';
import { useState } from 'react';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { BoardOption } from './flow-model.ts';

export function FlowFilters(props: {
  boards: BoardOption[];
  board: string;
  /** The first and the last day shown. */
  days: { from?: string; to?: string };
}) {
  const t = useT();
  const calendar = { locale: useLocale(), weekStart: useWeekStart() };
  const [board, setBoard] = useState(props.board);
  return (
    <form
      method="get"
      action="/analytics/tasks"
      aria-label={t('taskFlow.filters')}
      className="flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-3"
    >
      <SelectField
        name="board"
        label={t('taskFlow.board')}
        value={board}
        options={props.boards.map(({ id, name }) => ({ value: id, label: name }))}
        onChange={setBoard}
      />
      {(['from', 'to'] as const).map((name) => (
        <JalaliDatePicker
          key={name}
          name={name}
          label={t(`analytics.${name}`)}
          {...(props.days[name] ? { value: props.days[name] } : {})}
          {...calendar}
        />
      ))}
      <Button type="submit">{t('analytics.apply')}</Button>
    </form>
  );
}
