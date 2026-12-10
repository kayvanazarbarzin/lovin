'use client';
// A user's account (T-347): disable/enable, end all sessions and, for a local account, reset the
// password. Each button shows only with its tenant-wide grant; the API checks again.
import { Button } from '@lavin/ui';
import { useState } from 'react';
import {
  resetPassword,
  revokeSessions,
  setAccountStatus,
} from '../../app/(app)/admin/users/account-actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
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
    <div className="flex flex-col gap-2 rounded-control border border-line p-4">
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

function StatusButtons(props: { user: UserSummary; can: AccountGrants; busy: boolean; run: Run }) {
  const t = useT();
  const { user, run } = props;
  const disabled = user.status === 'disabled';
  const toggle = () =>
    run(
      () => setAccountStatus(user.id, disabled ? 'active' : 'disabled'),
      (value) => (value.status === 'active' ? 'users.account.enabled' : 'users.account.disabled'),
    );
  const revoke = () =>
    run(
      () => revokeSessions(user.id),
      () => 'users.account.revoked',
    );
  return (
    <div className="flex flex-wrap gap-2">
      {props.can.disable ? (
        <Button variant="secondary" disabled={props.busy} onClick={toggle}>
          {t(disabled ? 'users.account.enable' : 'users.account.disable')}
        </Button>
      ) : null}
      {props.can.revoke ? (
        <Button variant="secondary" disabled={props.busy} onClick={revoke}>
          {t('users.account.revoke')}
        </Button>
      ) : null}
    </div>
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
      <h2 id="account-title" className="font-semibold">
        {t('users.account.title')} · {t(status)}
      </h2>
      {user.source === 'ad' ? (
        <p className="text-sm text-muted">{t('users.account.adHint')}</p>
      ) : null}
      <StatusButtons user={user} can={can} busy={busy} run={run} />
      {can.update && user.source === 'local' ? <ResetPassword busy={busy} onReset={reset} /> : null}
      <ActionStatus message={message} />
    </section>
  );
}
