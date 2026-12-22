'use client';
// The territories of the quota page (T-503, T-594): the table and, for managers, one form that makes
// a territory or edits the one picked with «ویرایش». A save returns the form to «قلمرو تازه».
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { territoryChoices, type GroupChoice, type Territory } from './quota-model.ts';
import { RemoveButton, TerritoryForm, useAction } from './TerritoryForm.tsx';

const cell = 'p-2 text-start align-top';

function TerritoryRow(props: { territory: Territory; manage: boolean; onEdit: () => void }) {
  const t = useT();
  const { territory } = props;
  return (
    <tr className="border-b border-line">
      <td className={cell}>{territory.name}</td>
      <td className={cell}>
        {territory.groups.map((group) => group.name).join(t('common.listSeparator'))}
      </td>
      {props.manage ? (
        <td className={cell}>
          <div className="flex flex-wrap items-start gap-2">
            <Button variant="secondary" size="sm" onClick={props.onEdit}>
              {t('quota.territory.edit', { name: territory.name })}
            </Button>
            <RemoveButton
              kind="territories"
              id={territory.id}
              version={territory.version}
              name={territory.name}
            />
          </div>
        </td>
      ) : null}
    </tr>
  );
}

function TerritoryTable(props: {
  territories: Territory[];
  manage: boolean;
  onEdit: (id: string) => void;
}) {
  const t = useT();
  if (!props.territories.length) return <p className="text-sm">{t('quota.territory.empty')}</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line">
          <th className={cell}>{t('quota.territory.name')}</th>
          <th className={cell}>{t('quota.territory.groups')}</th>
          {props.manage ? <th className={cell}>{t('quota.actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {props.territories.map((territory) => (
          <TerritoryRow
            key={territory.id}
            territory={territory}
            manage={props.manage}
            onEdit={() => props.onEdit(territory.id)}
          />
        ))}
      </tbody>
    </table>
  );
}

export function TerritoryAdmin(props: {
  territories: Territory[];
  groups: GroupChoice[];
  manage: boolean;
}) {
  const t = useT();
  const action = useAction();
  const [editingId, setEditingId] = useState<string | null>(null);
  // Looked up afresh on every render, so a save's refreshed version is the one sent next.
  const editing = props.territories.find((territory) => territory.id === editingId) ?? null;
  const choices = territoryChoices(props.groups, editing);
  function edit(id: string | null) {
    action.clear();
    setEditingId(id);
  }
  return (
    <>
      <TerritoryTable territories={props.territories} manage={props.manage} onEdit={edit} />
      {props.manage && choices.length ? (
        <TerritoryForm
          groups={choices}
          editing={editing}
          action={action}
          onDone={() => setEditingId(null)}
          onCancel={() => edit(null)}
        />
      ) : null}
      {props.manage && !choices.length ? (
        <p className="text-sm text-muted">{t('quota.territory.noGroups')}</p>
      ) : null}
    </>
  );
}
