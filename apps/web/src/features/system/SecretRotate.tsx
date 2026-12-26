'use client';
// Write-only rotation of one named secret (T-351): the field is cleared after sending and the value
// is never shown again; the list then shows the new fingerprint.
import { Button, Input } from '@lavin/ui';
import { useState, useTransition, type FormEvent } from 'react';
import { rotateSecret, type RotateOutcome } from '../../app/(app)/admin/system/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';

export function SecretRotate({ name }: { name: string }) {
  const t = useT();
  const [value, setValue] = useState('');
  const [outcome, setOutcome] = useState<RotateOutcome>();
  const [pending, startTransition] = useTransition();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const sent = value;
    setValue('');
    startTransition(async () => setOutcome(await settled(rotateSecret(name, sent))));
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Input
        type="password"
        autoComplete="new-password"
        label={t('system.secrets.newValue')}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        required
      />
      <Button type="submit" disabled={pending || !value}>
        {t('system.secrets.rotate')}
      </Button>
      <p role="status" className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}>
        {outcome
          ? t(
              outcome.ok
                ? 'system.secrets.rotated'
                : problemKey({ AUTHZ_DENIED: 'common.forbidden' }, { code: outcome.code }),
            )
          : null}
      </p>
    </form>
  );
}
