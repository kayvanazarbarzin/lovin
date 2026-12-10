'use client';
// Name, Jalali period and rial budget, shared by the new-workspace and new-campaign forms (T-326).
import { Input, JalaliDatePicker } from '@lavin/ui';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import type { PeriodForm } from './campaign-model.ts';

export interface PeriodFieldsProps {
  form: PeriodForm;
  set: (key: keyof PeriodForm, value: string) => void;
  nameLabel: 'marketing.workspace.name' | 'marketing.campaign.name';
}

export function PeriodFields({ form, set, nameLabel }: PeriodFieldsProps) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  return (
    <>
      <Input
        label={t(nameLabel)}
        required
        maxLength={200}
        value={form.name}
        onChange={(event) => set('name', event.target.value)}
      />
      <JalaliDatePicker
        label={t('marketing.startsAt')}
        value={form.starts_at}
        onChange={(value) => set('starts_at', value ?? '')}
        locale={locale}
        weekStart={weekStart}
      />
      <JalaliDatePicker
        label={t('marketing.endsAt')}
        value={form.ends_at}
        onChange={(value) => set('ends_at', value ?? '')}
        locale={locale}
        weekStart={weekStart}
      />
      <Input
        label={t('marketing.budget')}
        hint={t('marketing.budgetHint')}
        inputMode="numeric"
        dir="ltr"
        maxLength={16}
        value={form.budget}
        onChange={(event) => set('budget', event.target.value)}
      />
    </>
  );
}
