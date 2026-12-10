'use client';
// EVAL golden sets (T-410): the suites in the caller's scope and, for `eval.suite.edit`, a form for
// a new suite in one of the business units the API offers (GET /eval/units).
import { formatNumber } from '@lavin/i18n';
import { Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createSuite } from '../../app/(app)/eval/actions.ts';
import { FormShell } from '../marketing/FormShell.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { Suite } from './eval-model.ts';
import { useEvalAction } from './use-eval-action.ts';

export interface SuitesViewProps {
  suites: Suite[];
  units: { id: string; name: string }[];
}

function useNewSuite(unitId: string) {
  const router = useRouter();
  const action = useEvalAction();
  const [form, setForm] = useState({ key: '', name: '', unitId });
  const set = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = () =>
    action.run(
      () => createSuite(form),
      (suite) => router.push(`/eval/suites/${suite.id}`),
    );
  return { action, form, set, save };
}

function NewSuite({ units }: { units: SuitesViewProps['units'] }) {
  const t = useT();
  const { action, form, set, save } = useNewSuite(units[0]?.id ?? '');
  return (
    <FormShell
      label={t('eval.suite.new')}
      submit={t('eval.suite.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <Input
        label={t('eval.suite.key')}
        hint={t('eval.suite.keyHint')}
        dir="ltr"
        maxLength={64}
        value={form.key}
        onChange={(event) => set('key', event.target.value)}
      />
      <Input
        label={t('eval.suite.name')}
        maxLength={200}
        value={form.name}
        onChange={(event) => set('name', event.target.value)}
      />
      <SelectField
        label={t('eval.suite.unit')}
        value={form.unitId}
        options={units.map((unit) => ({ value: unit.id, label: unit.name }))}
        onChange={(value) => set('unitId', value)}
      />
    </FormShell>
  );
}

function SuiteTable({ suites }: { suites: Suite[] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <table className="w-full text-sm">
      <caption className="text-start font-semibold">{t('eval.suite.list')}</caption>
      <thead>
        <tr className="border-b border-line text-start">
          <th className="p-2 text-start">{t('eval.suite.name')}</th>
          <th className="p-2 text-start">{t('eval.suite.key')}</th>
          <th className="p-2 text-start">{t('eval.suite.version')}</th>
          <th className="p-2 text-start">{t('eval.suite.cases')}</th>
        </tr>
      </thead>
      <tbody>
        {suites.map((suite) => (
          <tr key={suite.id} className="border-b border-line">
            <td className="p-2">
              <a href={`/eval/suites/${suite.id}`} className="text-brand-700 underline" dir="auto">
                {suite.name}
              </a>
            </td>
            <td className="p-2">
              <bdi dir="ltr">{suite.key}</bdi>
            </td>
            <td className="p-2">{formatNumber(suite.current_version, locale)}</td>
            <td className="p-2">{formatNumber(suite.case_count ?? 0, locale)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function SuitesView(props: SuitesViewProps) {
  const t = useT();
  return (
    <div className="flex flex-col gap-6">
      {props.units.length > 0 ? <NewSuite units={props.units} /> : null}
      {props.suites.length === 0 ? (
        <p>{t('eval.suite.empty')}</p>
      ) : (
        <SuiteTable suites={props.suites} />
      )}
    </div>
  );
}
