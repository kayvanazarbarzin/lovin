'use client';
// New business units and teams, and renaming one (T-348); shown with `admin.settings.change`.
import { Button, Input } from '@lavin/ui';
import { useState, type FormEvent } from 'react';
import { createTeam, createUnit, renameNode } from '../../app/(app)/admin/organization/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { ActionStatus } from '../users/ActionStatus.tsx';
import { Choice } from '../users/BindingAdder.tsx';
import type { MemberKind, Unit } from './model.ts';
import { useChange, type Run } from './useChange.ts';

const FORM = 'flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-4';
const submitted = (action: () => void) => (event: FormEvent) => {
  event.preventDefault();
  action();
};

const UnitOptions = ({ units }: { units: Unit[] }) =>
  units.map((unit) => (
    <option key={unit.id} value={unit.id}>
      {unit.name}
    </option>
  ));

function NewUnit({ units, busy, run }: { units: Unit[]; busy: boolean; run: Run }) {
  const t = useT();
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const save = () =>
    run(
      () => createUnit(name, parent || null),
      'organization.done.saved',
      () => setName(''),
    );
  return (
    <form onSubmit={submitted(save)} className={FORM} aria-label={t('organization.newUnit')}>
      <Input
        label={t('organization.newUnit')}
        required
        maxLength={100}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Choice label={t('organization.parent')} value={parent} onChange={setParent}>
        <option value="">{t('organization.noParent')}</option>
        <UnitOptions units={units} />
      </Choice>
      <Button type="submit" variant="secondary" disabled={busy || !name.trim()}>
        {t('organization.add')}
      </Button>
    </form>
  );
}

function NewTeam({ units, busy, run }: { units: Unit[]; busy: boolean; run: Run }) {
  const t = useT();
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const save = () =>
    run(
      () => createTeam(unit, name),
      'organization.done.saved',
      () => setName(''),
    );
  return (
    <form onSubmit={submitted(save)} className={FORM} aria-label={t('organization.newTeam')}>
      <Choice label={t('organization.unit')} value={unit} onChange={setUnit}>
        <option value="">{t('organization.chooseUnit')}</option>
        <UnitOptions units={units} />
      </Choice>
      <Input
        label={t('organization.newTeam')}
        required
        maxLength={100}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" variant="secondary" disabled={busy || !name.trim() || !unit}>
        {t('organization.add')}
      </Button>
    </form>
  );
}

export function StructureForms({ units }: { units: Unit[] }) {
  const { busy, run, message } = useChange();
  return (
    <div className="flex flex-col gap-3">
      <NewUnit units={units} busy={busy} run={run} />
      {units.length > 0 ? <NewTeam units={units} busy={busy} run={run} /> : null}
      <ActionStatus message={message} />
    </div>
  );
}

export function RenameNode(props: { kind: MemberKind; id: string; name: string }) {
  const t = useT();
  const { busy, run, message } = useChange();
  const [name, setName] = useState(props.name);
  const save = () => run(() => renameNode(props.kind, props.id, name), 'organization.done.saved');
  return (
    <form onSubmit={submitted(save)} className={FORM} aria-label={t('organization.rename')}>
      <Input
        label={t('organization.renameLabel', { name: props.name })}
        required
        maxLength={100}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Button
        type="submit"
        variant="secondary"
        disabled={busy || !name.trim() || name === props.name}
      >
        {t('organization.rename')}
      </Button>
      <ActionStatus message={message} />
    </form>
  );
}
