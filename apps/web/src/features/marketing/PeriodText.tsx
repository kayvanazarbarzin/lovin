'use client';
// A workspace's or campaign's Jalali period and budget, one line (T-326).
import { formatDate, formatNumber } from '@lavin/i18n';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

export interface PeriodTextProps {
  item: { starts_at: string; ends_at: string; budget: { amount: string; currency: string } | null };
}

export function PeriodText({ item }: PeriodTextProps) {
  const t = useT();
  const locale = useLocale();
  const [from, to] = [new Date(item.starts_at), new Date(item.ends_at)];
  const period = t('marketing.period', {
    from: formatDate(from, { locale }),
    to: formatDate(to, { locale }),
  });
  const budget = item.budget
    ? ` · ${t('marketing.budgetValue', { amount: formatNumber(Number(item.budget.amount), locale), currency: item.budget.currency })}`
    : '';
  return (
    <p className="text-sm text-muted" data-testid="period">
      {period}
      {budget}
    </p>
  );
}
