'use client';
// Dashboard filters (T-330): a GET form, so the URL holds the view and a reload or a shared link
// shows the same figures. The Jalali pickers submit the UTC start of the chosen days; channel,
// campaign and team offer only what the caller's scope has (from the API).
import type { Translate } from '@lavin/i18n';
import { Button, JalaliDatePicker, Select, type SelectOption } from '@lavin/ui';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { ALL, type DashboardData, type DashboardFilters as Filters } from './dashboard-model.ts';

export interface DashboardFiltersProps {
  filters: Filters;
  /** The period the API used, as its first and last day, shown when the URL names none. */
  period: { from: string; lastDay: string };
  options: DashboardData['options'];
}

type Choice = {
  name: 'channel' | 'campaign_id' | 'team_id';
  label: string;
  options: SelectOption[];
};

function choices(t: Translate, options: DashboardData['options']): Choice[] {
  const all = { value: ALL, label: t('analytics.all') };
  const named = (items: { id: string; name: string }[]) =>
    items.map((item) => ({ value: item.id, label: item.name }));
  const channels = options.channels.map((channel) => ({
    value: channel,
    label: channel === 'unknown' ? t('analytics.unknownChannel') : channel,
  }));
  return [
    { name: 'channel', label: t('analytics.channel'), options: [all, ...channels] },
    {
      name: 'campaign_id',
      label: t('analytics.campaign'),
      options: [all, ...named(options.campaigns)],
    },
    { name: 'team_id', label: t('analytics.team'), options: [all, ...named(options.teams)] },
  ];
}

export function DashboardFilters({ filters, period, options }: DashboardFiltersProps) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  return (
    <form
      method="get"
      action="/analytics"
      aria-label={t('analytics.filters')}
      className="flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-3"
    >
      <JalaliDatePicker
        name="from"
        label={t('analytics.from')}
        value={filters.from ?? period.from}
        locale={locale}
        weekStart={weekStart}
      />
      <JalaliDatePicker
        name="to"
        label={t('analytics.to')}
        value={filters.to ?? period.lastDay}
        locale={locale}
        weekStart={weekStart}
      />
      {choices(t, options).map((choice) => (
        <Select
          key={choice.name}
          name={choice.name}
          label={choice.label}
          options={choice.options}
          defaultValue={filters[choice.name] ?? ALL}
          locale={locale}
        />
      ))}
      <Button type="submit">{t('analytics.apply')}</Button>
    </form>
  );
}
