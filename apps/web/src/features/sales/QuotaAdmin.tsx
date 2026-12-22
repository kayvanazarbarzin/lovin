'use client';
// The quotas of the quota page (T-503, T-597): the year's table and, for managers, one form that
// makes a quota or edits the period and amount of the one picked with «ویرایش». A save returns
// the form to «سهمیهٔ تازه».
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { QuotaForm, type QuotaChoices } from './QuotaForm.tsx';
import { amountText, ownerLabel, periodLabel, type Quota } from './quota-model.ts';
import { RemoveButton, useAction } from './TerritoryForm.tsx';

const cell = 'p-2 text-start align-top';

function QuotaRow(props: { quota: Quota; manage: boolean; onEdit: () => void }) {
  const t = useT();
  const locale = useLocale();
  const { quota } = props;
  const owner = ownerLabel(quota, t);
  return (
    <tr className="border-b border-line">
      <td className={cell}>{owner}</td>
      <td className={cell}>{quota.team_name}</td>
      <td className={cell}>{periodLabel(quota.period, t, locale)}</td>
      <td className={cell}>{amountText(quota.target_amount, quota.currency, locale)}</td>
      {props.manage ? (
        <td className={cell}>
          <div className="flex flex-wrap items-start gap-2">
            <Button variant="secondary" size="sm" onClick={props.onEdit}>
              {t('quota.edit', { name: owner })}
            </Button>
            <RemoveButton kind="quotas" id={quota.id} version={quota.version} name={owner} />
          </div>
        </td>
      ) : null}
    </tr>
  );
}

function QuotaTable(props: { quotas: Quota[]; manage: boolean; onEdit: (id: string) => void }) {
  const t = useT();
  if (!props.quotas.length) return <p className="text-sm">{t('quota.empty')}</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line">
          <th className={cell}>{t('quota.owner')}</th>
          <th className={cell}>{t('quota.team')}</th>
          <th className={cell}>{t('quota.period')}</th>
          <th className={cell}>{t('quota.target')}</th>
          {props.manage ? <th className={cell}>{t('quota.actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {props.quotas.map((quota) => (
          <QuotaRow
            key={quota.id}
            quota={quota}
            manage={props.manage}
            onEdit={() => props.onEdit(quota.id)}
          />
        ))}
      </tbody>
    </table>
  );
}

export function QuotaAdmin(props: {
  quotas: Quota[];
  choices: QuotaChoices;
  year: number;
  manage: boolean;
}) {
  const action = useAction();
  const [editingId, setEditingId] = useState<string | null>(null);
  // Looked up afresh on every render, so a save's refreshed version is the one sent next.
  const editing = props.quotas.find((quota) => quota.id === editingId) ?? null;
  function edit(id: string | null) {
    action.clear();
    setEditingId(id);
  }
  return (
    <>
      <QuotaTable quotas={props.quotas} manage={props.manage} onEdit={edit} />
      {props.manage ? (
        <QuotaForm
          key={editing?.id ?? 'new'}
          choices={props.choices}
          year={props.year}
          editing={editing}
          action={action}
          onDone={() => setEditingId(null)}
          onCancel={() => edit(null)}
        />
      ) : null}
    </>
  );
}
