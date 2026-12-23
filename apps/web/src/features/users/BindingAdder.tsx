'use client';
// One new binding: a role and where it applies (the whole organization, a unit or a team).
import { Button } from '@lavin/ui';
import { useId, useState, type ReactNode } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { SCOPE_LABEL, type Binding, type BindingScope, type RolesView } from './model.ts';

/** The units and teams a binding may be narrowed to. */
export type ScopeTargets = Pick<RolesView['choices'], 'business_units' | 'teams'>;

export function Choice(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {props.label}
      </label>
      <select
        id={id}
        className="h-10 rounded-control border border-line px-3 text-sm"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      >
        {props.children}
      </select>
    </div>
  );
}

interface Props {
  choices: RolesView['choices'];
  disabled: boolean;
  onAdd: (binding: Binding) => void;
  /** Group mappings (T-347) put their group field first and wait for it. */
  legend?: string;
  extraReady?: boolean;
  children?: ReactNode;
}

/** Where a grant applies; plugin switches (T-545) reuse it. */
export function ScopeChoices(props: {
  choices: ScopeTargets;
  scope: BindingScope;
  target: string;
  onScope: (scope: BindingScope) => void;
  onTarget: (target: string) => void;
}) {
  const t = useT();
  const { scope } = props;
  const targets = scope === 'business_unit' ? props.choices.business_units : props.choices.teams;
  return (
    <>
      <Choice
        label={t('users.scope')}
        value={scope}
        onChange={(value) => props.onScope(value as BindingScope)}
      >
        <option value="tenant">{t('users.scope.tenant')}</option>
        <option value="business_unit">{t('users.scope.business_unit')}</option>
        <option value="team">{t('users.scope.team')}</option>
      </Choice>
      {scope === 'tenant' ? null : (
        <Choice label={t(SCOPE_LABEL[scope])} value={props.target} onChange={props.onTarget}>
          <option value="">{t('users.chooseTarget')}</option>
          {targets.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Choice>
      )}
    </>
  );
}

export function BindingAdder({ choices, disabled, onAdd, extraReady = true, ...slot }: Props) {
  const t = useT();
  const [roleId, setRoleId] = useState('');
  const [scope, setScope] = useState<BindingScope>('tenant');
  const [target, setTarget] = useState('');
  const ready = extraReady && roleId !== '' && (scope === 'tenant' || target !== '');
  const add = () => {
    onAdd({ role_id: roleId, scope_type: scope, scope_id: scope === 'tenant' ? null : target });
    setRoleId('');
  };
  const changeScope = (value: BindingScope) => {
    setScope(value);
    setTarget('');
  };
  return (
    <fieldset className="flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-4">
      <legend className="px-1 text-sm font-semibold">{slot.legend ?? t('users.addTitle')}</legend>
      {slot.children}
      <Choice label={t('users.role')} value={roleId} onChange={setRoleId}>
        <option value="">{t('users.chooseRole')}</option>
        {choices.roles.map((role) => (
          <option key={role.id} value={role.id}>
            {role.sensitive ? `${role.name} — ${t('users.sensitive')}` : role.name}
          </option>
        ))}
      </Choice>
      <ScopeChoices {...{ choices, scope, target }} onScope={changeScope} onTarget={setTarget} />
      <Button type="button" variant="secondary" disabled={disabled || !ready} onClick={add}>
        {t('users.add')}
      </Button>
    </fieldset>
  );
}
