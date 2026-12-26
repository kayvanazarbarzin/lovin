'use client';
// Create a local account (T-347). On success the user's page opens with how the password went.
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type FormEvent } from 'react';
import { createUser } from '../../app/(app)/admin/users/account-actions.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { refusalMessage, type PasswordChoice } from './model.ts';
import { PasswordFields } from './PasswordFields.tsx';

function NameFields() {
  const t = useT();
  return (
    <>
      <Input
        name="username"
        label={t('users.field.username')}
        dir="ltr"
        autoComplete="off"
        required
        pattern="[a-z0-9][a-z0-9._\-]{2,63}"
        maxLength={64}
      />
      <Input name="first_name" label={t('users.field.firstName')} required maxLength={100} />
      <Input name="last_name" label={t('users.field.lastName')} required maxLength={100} />
      <Input name="email" type="email" label={t('users.field.email')} dir="ltr" maxLength={254} />
    </>
  );
}

export function NewUserForm() {
  const t = useT();
  const router = useRouter();
  const [password, setPassword] = useState<PasswordChoice>({ method: 'temporary', value: '' });
  const [error, setError] = useState('');
  const [busy, start] = useTransition();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? '').trim();
    const user = {
      username: field('username'),
      first_name: field('first_name'),
      last_name: field('last_name'),
      email: field('email') || null,
      password,
    };
    start(async () => {
      const outcome = await settled(createUser(user));
      if (outcome.ok)
        router.push(`/admin/users/${outcome.value.id}?created=${outcome.value.password}`);
      else setError(refusalMessage(outcome.code, t));
    });
  };
  return (
    <form onSubmit={submit} className="flex max-w-lg flex-col gap-4">
      <NameFields />
      <PasswordFields value={password} onChange={setPassword} />
      <div>
        <Button type="submit" disabled={busy}>
          {t('users.create')}
        </Button>
      </div>
      <p role="status" className="text-danger-600">
        {error}
      </p>
    </form>
  );
}
