'use client';
// Marketing workspaces (T-326): a new-workspace form for holders of `marketing.campaign.create`
// (unit, name, goal, market, Jalali period, budget) and the list of workspaces in scope.
import { Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createWorkspace } from '../../app/(app)/marketing/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { Workspace, WorkspaceForm } from './campaign-model.ts';
import { FormShell, useAction } from './FormShell.tsx';
import { PeriodFields } from './PeriodFields.tsx';
import { PeriodText } from './PeriodText.tsx';

export interface WorkspacesViewProps {
  workspaces: Workspace[];
  units: { id: string; name: string }[];
  canCreate: boolean;
}

const blank = (unitId: string): WorkspaceForm => ({
  business_unit_id: unitId,
  name: '',
  goal: '',
  market: '',
  starts_at: '',
  ends_at: '',
  budget: '',
});

function NewWorkspace({ units }: { units: WorkspacesViewProps['units'] }) {
  const t = useT();
  const router = useRouter();
  const [form, setForm] = useState(() => blank(units[0]?.id ?? ''));
  const action = useAction();
  const set = (key: keyof WorkspaceForm, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = () =>
    action.run(
      () => createWorkspace(form),
      (workspace) => router.push(`/marketing/workspaces/${workspace.id}`),
    );
  const text = (key: 'goal' | 'market') => (
    <Input
      label={t(`marketing.workspace.${key}`)}
      maxLength={2000}
      value={form[key]}
      onChange={(event) => set(key, event.target.value)}
    />
  );
  return (
    <FormShell
      label={t('marketing.workspace.new')}
      submit={t('marketing.workspace.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <SelectField
        label={t('marketing.workspace.unit')}
        value={form.business_unit_id}
        options={units.map((unit) => ({ value: unit.id, label: unit.name }))}
        onChange={(value) => set('business_unit_id', value)}
      />
      <PeriodFields form={form} set={set} nameLabel="marketing.workspace.name" />
      {text('goal')}
      {text('market')}
    </FormShell>
  );
}

function WorkspaceItem({ workspace }: { workspace: Workspace }) {
  return (
    <li className="rounded-control border border-line bg-surface p-3">
      <a
        href={`/marketing/workspaces/${workspace.id}`}
        className="font-semibold text-brand-700 underline"
        dir="auto"
      >
        {workspace.name}
      </a>
      <PeriodText item={workspace} />
      {workspace.goal ? <p dir="auto">{workspace.goal}</p> : null}
    </li>
  );
}

export function WorkspacesView(props: WorkspacesViewProps) {
  const t = useT();
  return (
    <div className="flex flex-col gap-4">
      {props.canCreate && props.units.length > 0 ? <NewWorkspace units={props.units} /> : null}
      {props.workspaces.length === 0 ? (
        <p>{t('marketing.workspace.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('marketing.workspace.list')}>
          {props.workspaces.map((workspace) => (
            <WorkspaceItem key={workspace.id} workspace={workspace} />
          ))}
        </ul>
      )}
    </div>
  );
}
