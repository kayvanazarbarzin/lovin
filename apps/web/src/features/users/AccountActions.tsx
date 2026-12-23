'use client';
// A user's account (T-347): disable/enable, end all sessions and, for a local account, reset the
// password. Each button shows only with its tenant-wide grant; the API checks again.
import { Button, ConfirmButton } from '@lavin/ui';
import { useState } from 'react';
import {
  resetPassword,
  revokeSessions,
  setAccountStatus,
} from '../../app/(app)/admin/users/account-actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { ActionStatus, useAction } from './ActionStatus.tsx';
import type { PasswordChoice, UserSummary } from './model.ts';
import { PasswordFields } from './PasswordFields.tsx';

export interface AccountGrants {
  update: boolean;
  disable: boolean;
  revoke: boolean;
}

function ResetPassword(props: { busy: boolean; onReset: (password: PasswordChoice) => void }) {
  const t = useT();
  const [password, setPassword] = useState<PasswordChoice>({ method: 'temporary', value: '' });
  const ready = password.method === 'email' || password.value.length >= 12;
  const reset = () => {
    props.onReset(password);
    setPassword({ method: 'temporary', value: '' });
  };
  return (
    <div className="flex flex-col gap-2 rounded-control border border-line bg-surface p-4">
      <PasswordFields value={password} onChange={setPassword} />
      <div>
        <Button variant="secondary" disabled={props.busy || !ready} onClick={reset}>
          {t('users.account.reset')}
        </Button>
      </div>
    </div>
  );
}

type Run = ReturnType<typeof useAction>['run'];

type Part = { user: UserSummary; busy: boolean; run: Run };

/** Enabling acts at once; disabling, which locks a person out, asks first. */
function StatusButton({ user, busy, run }: Part) {
  const t = useT();
  const locale = useLocale();
  const disabled = user.status === 'disabled';
  const toggle = () =>
    run(
      () => setAccountStatus(user.id, disabled ? 'active' : 'disabled'),
      (value) => (value.status === 'active' ? 'users.account.enabled' : 'users.account.disabled'),
    );
  if (disabled)
    return (
      <Button variant="secondary" disabled={busy} onClick={toggle}>
        {t('users.account.enable')}
      </Button>
    );
  return (
    <ConfirmButton
      locale={locale}
      disabled={busy}
      question={t('users.account.disable.question', { name: user.display_name })}
      consequence={t('users.account.disable.consequence')}
      action={t('users.account.disable')}
      onConfirm={toggle}
    />
  );
}

function RevokeButton({ user, busy, run }: Part) {
  const t = useT();
  const locale = useLocale();
  const revoke = () =>
    run(
      () => revokeSessions(user.id),
      () => 'users.account.revoked',
    );
  return (
    <ConfirmButton
      locale={locale}
      disabled={busy}
      question={t('users.account.revoke.question', { name: user.display_name })}
      consequence={t('users.account.revoke.consequence')}
      action={t('users.account.revoke')}
      onConfirm={revoke}
    />
  );
}

export function AccountActions({ user, can }: { user: UserSummary; can: AccountGrants }) {
  const t = useT();
  const { busy, run, message } = useAction();
  const reset = (password: PasswordChoice) =>
    run(
      () => resetPassword(user.id, password),
      (value) =>
        value.password === 'emailed' ? 'users.account.resetEmailed' : 'users.account.resetSet',
    );
  const status = user.status === 'disabled' ? 'users.status.disabled' : 'users.status.active';
  return (
    <section aria-labelledby="account-title" className="flex flex-col gap-3">
      <h2 id="account-title">
        {t('users.account.title')} · {t(status)}
      </h2>
      {user.source === 'ad' ? (
        <p className="text-sm text-muted">{t('users.account.adHint')}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {can.disable ? <StatusButton {...{ user, busy, run }} /> : null}
        {can.revoke ? <RevokeButton {...{ user, busy, run }} /> : null}
      </div>
      {can.update && user.source === 'local' ? <ResetPassword busy={busy} onReset={reset} /> : null}
      <ActionStatus message={message} />
    </section>
  );
}
