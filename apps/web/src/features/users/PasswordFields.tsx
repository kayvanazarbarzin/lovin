'use client';
// How a local account's password is set (T-347): a temporary one the admin types (changed at the
// first sign-in) or a link e-mailed through the notification account. The value stays in memory.
import type { MessageKey } from '@lavin/i18n';
import { Input } from '@lavin/ui';
import { useId } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import type { PasswordChoice } from './model.ts';

function Method(props: { name: string; checked: boolean; label: MessageKey; onPick: () => void }) {
  const t = useT();
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="radio" name={props.name} checked={props.checked} onChange={props.onPick} />
      {t(props.label)}
    </label>
  );
}

export function PasswordFields(props: {
  value: PasswordChoice;
  onChange: (value: PasswordChoice) => void;
}) {
  const t = useT();
  const name = useId();
  const { value, onChange } = props;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t('users.password.method')}</legend>
      <Method
        name={name}
        checked={value.method === 'temporary'}
        label="users.password.temporary"
        onPick={() => onChange({ method: 'temporary', value: '' })}
      />
      <Method
        name={name}
        checked={value.method === 'email'}
        label="users.password.email"
        onPick={() => onChange({ method: 'email' })}
      />
      {value.method === 'temporary' ? (
        <Input
          label={t('users.password.value')}
          hint={t('users.password.hint')}
          type="password"
          autoComplete="new-password"
          dir="ltr"
          required
          minLength={12}
          maxLength={128}
          value={value.value}
          onChange={(event) => onChange({ method: 'temporary', value: event.target.value })}
        />
      ) : null}
    </fieldset>
  );
}
