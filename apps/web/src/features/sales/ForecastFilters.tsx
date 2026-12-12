'use client';
// The forecast page's period and owner-type choice (T-504): a plain GET form, so the selection
// lives in the address and the page reads it on the server.
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { ForecastSelection } from './forecast-model.ts';
import { monthName, OWNER_TYPES, yearText } from './quota-model.ts';

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
const QUARTERS = [1, 2, 3, 4];

function PeriodChoice({ selection }: { selection: ForecastSelection }) {
  const t = useT();
  const locale = useLocale();
  const [kind, setKind] = useState<string>(selection.kind);
  const [number, setNumber] = useState(String(selection.number));
  const numbers = (kind === 'month' ? MONTHS : QUARTERS).map((value) => ({
    value: String(value),
    label: kind === 'month' ? monthName(value, locale) : t('quota.quarter', { number: value }),
  }));
  const kinds = (['month', 'quarter'] as const).map((value) => ({
    value,
    label: t(`quota.periodKind.${value}`),
  }));
  const changeKind = (value: string) => {
    setKind(value);
    setNumber('1');
  };
  return (
    <>
      <SelectField
        label={t('quota.periodKind')}
        name="kind"
        value={kind}
        options={kinds}
        onChange={changeKind}
      />
      <SelectField
        label={t('quota.period')}
        name="number"
        value={number}
        options={numbers}
        onChange={setNumber}
      />
    </>
  );
}

export function ForecastFilters({ selection }: { selection: ForecastSelection }) {
  const t = useT();
  const locale = useLocale();
  const [by, setBy] = useState<string>(selection.by);
  const types = OWNER_TYPES.map((type) => ({ value: type, label: t(`quota.ownerType.${type}`) }));
  return (
    <form method="get" className="flex flex-wrap items-end gap-3" aria-label={t('forecast.choose')}>
      <Input
        label={t('quota.year')}
        name="year"
        inputMode="numeric"
        defaultValue={yearText(selection.year, locale)}
      />
      <PeriodChoice selection={selection} />
      <SelectField label={t('forecast.by')} name="by" value={by} options={types} onChange={setBy} />
      <Button type="submit" variant="secondary">
        {t('quota.show')}
      </Button>
    </form>
  );
}
