'use client';
// Import of a suite's next version from a CSV or JSON file (T-410, PRD EVL-001). The whole file is
// refused when one row is wrong; the API's row errors are listed with their row and column.
import { formatNumber } from '@lavin/i18n';
import { DataTable } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { importCases } from '../../app/(app)/eval/actions.ts';
import { settled } from '../../lib/settled.ts';
import { FormShell } from '../marketing/FormShell.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { importFile, rowErrors, type RowError, type Suite } from './eval-model.ts';
import { FileField } from './FileField.tsx';
import { rowErrorText } from './problems.ts';
import { useEvalAction } from './use-eval-action.ts';

function RowErrors({ rows }: { rows: RowError[] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <DataTable className="md:col-span-2" data-testid="row-errors">
      <caption className="text-start font-semibold text-danger-600">
        {t('eval.import.rowErrors')}
      </caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('eval.import.row')}</th>
          <th scope="col">{t('eval.import.column')}</th>
          <th scope="col">{t('eval.import.problem')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.row}:${row.column}:${row.code}`} className="border-b border-line">
            <td>{formatNumber(row.row, locale)}</td>
            <td>
              <bdi dir="ltr">{row.column}</bdi>
            </td>
            <td>{rowErrorText(row.code, t)}</td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

function useImport(suite: Suite) {
  const t = useT();
  const router = useRouter();
  const action = useEvalAction();
  const [rows, setRows] = useState<RowError[]>([]);
  const submit = async (file: File | null) => {
    setRows([]);
    if (!file) return action.setNotice(t('eval.import.chooseFile'));
    const parsed = importFile(file.name, await file.text());
    if (!parsed) return action.setNotice(t('eval.problem.file'));
    const send = async () => {
      const outcome = await settled(
        importCases({
          suiteId: suite.id,
          version: suite.version,
          file: parsed,
        }),
      );
      if (!outcome.ok && 'errors' in outcome) setRows(rowErrors(outcome.errors));
      return outcome;
    };
    await action.run(send, (saved) => {
      router.push(`/eval/suites/${suite.id}?version=${saved.current_version}`);
      router.refresh();
    });
  };
  return { action, rows, submit };
}

export function ImportForm({ suite }: { suite: Suite }) {
  const t = useT();
  const { action, rows, submit } = useImport(suite);
  const [file, setFile] = useState<File | null>(null);
  return (
    <FormShell
      label={t('eval.import.title')}
      submit={t('eval.import.submit')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void submit(file)}
    >
      <FileField
        wide
        label={t('eval.import.file')}
        hint={t('eval.import.hint')}
        accept=".csv,.json,text/csv,application/json"
        onFile={setFile}
      />
      {rows.length ? <RowErrors rows={rows} /> : null}
    </FormShell>
  );
}
