'use client';
// Add/edit form of a channel account (T-341). Saving creates a pending version that becomes active
// only after a passing test; tokens and passwords typed here are sent once, then the inputs are
// cleared — the API never returns them.
import { Button, Input } from '@lavin/ui';
import { useRef, useState, useTransition } from 'react';
import { saveAccount } from '../../app/(app)/admin/channels/actions.ts';
import { SelectField } from '../shell/SelectField.tsx';
import {
  accountOutcomeMessage,
  CREATABLE,
  type AccountOutcome,
  type ChannelAccount,
  type Provider,
} from './account-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

const SECRETS = ['token', 'smtp_password', 'imap_password'];

function MailServer({ prefix, creating }: { prefix: 'smtp' | 'imap'; creating: boolean }) {
  const t = useT();
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="text-sm font-semibold">{t(`channels.admin.form.${prefix}`)}</legend>
      <Input
        name={`${prefix}_host`}
        dir="ltr"
        label={t('channels.admin.form.host')}
        required={creating}
      />
      <Input
        name={`${prefix}_port`}
        type="number"
        min={1}
        max={65535}
        dir="ltr"
        label={t('channels.admin.form.port')}
        defaultValue={prefix === 'smtp' ? 465 : 993}
      />
      <Input
        name={`${prefix}_user`}
        dir="ltr"
        label={t('channels.admin.form.user')}
        required={creating}
      />
      <Input
        name={`${prefix}_password`}
        type="password"
        autoComplete="new-password"
        label={t('channels.admin.form.password')}
        required={creating}
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name={`${prefix}_secure`} defaultChecked />
        {t('channels.admin.form.secure')}
      </label>
    </fieldset>
  );
}

function Credentials({ provider, creating }: { provider: Provider; creating: boolean }) {
  const t = useT();
  if (provider !== 'email')
    return (
      <Input
        name="token"
        type="password"
        autoComplete="new-password"
        dir="ltr"
        label={t('channels.admin.form.token')}
        hint={t(creating ? 'channels.admin.form.tokenHint' : 'channels.admin.form.keepHint')}
        required={creating}
      />
    );
  return (
    <>
      <p className="text-sm text-muted">
        {t(creating ? 'channels.admin.form.mailHint' : 'channels.admin.form.keepHint')}
      </p>
      <Input
        name="from"
        type="email"
        dir="ltr"
        label={t('channels.admin.form.from')}
        required={creating}
      />
      <MailServer prefix="smtp" creating={creating} />
      <MailServer prefix="imap" creating={creating} />
    </>
  );
}

function ModeField({ initial }: { initial: 'webhook' | 'polling' }) {
  const t = useT();
  const [mode, setMode] = useState(initial);
  return (
    <>
      <SelectField
        label={t('channels.admin.form.mode')}
        value={mode}
        options={(['webhook', 'polling'] as const).map((value) => ({
          value,
          label: t(`channels.mode.${value}`),
        }))}
        onChange={(value) => setMode(value as 'webhook' | 'polling')}
      />
      <input type="hidden" name="mode" value={mode} />
    </>
  );
}

function General(props: {
  account?: ChannelAccount | undefined;
  provider: Provider;
  pick: (p: Provider) => void;
}) {
  const t = useT();
  const { account, provider } = props;
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      {account ? null : (
        <SelectField
          label={t('channels.admin.form.provider')}
          value={provider}
          options={CREATABLE.map((value) => ({ value, label: t(`channels.provider.${value}`) }))}
          onChange={(value) => props.pick(value as Provider)}
        />
      )}
      <input type="hidden" name="provider" value={provider} />
      <Input
        name="display_name"
        label={t('channels.admin.form.name')}
        defaultValue={account?.display_name}
        required
      />
      {provider === 'email' ? null : <ModeField initial={account?.mode ?? 'webhook'} />}
    </fieldset>
  );
}

export function AccountForm({ account }: { account?: ChannelAccount | undefined }) {
  const t = useT();
  const [provider, setProvider] = useState<Provider>(account?.provider ?? 'bale');
  const [outcome, setOutcome] = useState<AccountOutcome>();
  const [pending, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const submit = (data: FormData) =>
    startTransition(async () => {
      setOutcome(await saveAccount(account?.id ?? null, provider, data));
      for (const name of SECRETS)
        form.current?.querySelectorAll<HTMLInputElement>(`[name=${name}]`).forEach((input) => {
          input.value = '';
        });
    });
  return (
    <form
      ref={form}
      aria-label={account ? account.display_name : t('channels.admin.add')}
      className="flex flex-col gap-4 rounded-control border border-line bg-surface p-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit(new FormData(event.currentTarget));
      }}
    >
      <General account={account} provider={provider} pick={setProvider} />
      <Credentials provider={provider} creating={!account} />
      <div>
        <Button type="submit" disabled={pending}>
          {t('channels.admin.form.save')}
        </Button>
      </div>
      <p role="status" className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}>
        {outcome ? accountOutcomeMessage(outcome, t) : null}
      </p>
    </form>
  );
}
