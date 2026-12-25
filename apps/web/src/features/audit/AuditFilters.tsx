'use client';
// The audit log's filters (T-612): a GET form, so the address holds the view. A person, a record or
// a request the list is narrowed to travels along as a hidden field.
import { Button, JalaliDatePicker } from '@lavin/ui';
import { useState } from 'react';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { AuditFilters as Filters } from './audit-model.ts';

const KEPT = ['actor', 'record', 'request'] as const;

export function AuditFilters(props: {
  filters: Filters;
  types: { value: string; label: string }[];
}) {
  const { filters } = props;
  const t = useT();
  const calendar = { locale: useLocale(), weekStart: useWeekStart() };
  const [type, setType] = useState(filters.type ?? '');
  return (
    <form
      method="get"
      action="/admin/audit"
      aria-label={t('audit.filters')}
      className="flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-3"
    >
      {(['from', 'to'] as const).map((name) => (
        <JalaliDatePicker
          key={name}
          name={name}
          label={t(`analytics.${name}`)}
          {...(filters[name] ? { value: filters[name] } : {})}
          {...calendar}
        />
      ))}
      <SelectField
        name="type"
        label={t('audit.type')}
        value={type}
        options={props.types}
        onChange={setType}
      />
      {KEPT.map((name) =>
        filters[name] ? <input key={name} type="hidden" name={name} value={filters[name]} /> : null,
      )}
      <Button type="submit">{t('analytics.apply')}</Button>
    </form>
  );
}
