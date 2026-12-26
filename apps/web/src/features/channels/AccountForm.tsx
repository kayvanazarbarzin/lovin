'use client';
// Add/edit form of a channel account (T-341). Saving creates a pending version that becomes active
// only after a passing test; tokens and passwords typed here are sent once, then the inputs are
// cleared — the API never returns them. T-552: a plugin account picks one of the plugins enabled
// with a channel adapter and takes the two secrets the admin also sets in the plugin. T-531: a
// Kavenegar SMS account takes its API key and sending line; an SMS panel account its definition.
import type { MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRef, useState, useTransition } from 'react';
import { saveAccount } from '../../app/(app)/admin/channels/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import {
  accountOutcomeMessage,
  CREATABLE,
  fixedMode,
  type AccountOutcome,
  type AdapterPlugin,
  type ChannelAccount,
  type Provider,
} from './account-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { MAIL_SECRETS, MailCredentials } from './MailCredentials.tsx';
import { SMS_SECRET_FIELDS, type SmsPresetChoice } from './sms-panel-model.ts';
import { SmsPanelCredentials } from './SmsPanelCredentials.tsx';

const SECRETS = [
  'token',
  'signing_secret',
  'webhook_secret',
  ...SMS_SECRET_FIELDS,
  ...MAIL_SECRETS,
];

/** Write-only on edit: an empty field keeps the stored secret. */
function PluginSecrets({ creating }: { creating: boolean }) {
  const t = useT();
  const secret = (name: string, label: MessageKey, keep: MessageKey) => (
    <Input
      name={name}
      type="password"
      autoComplete="new-password"
      dir="ltr"
      minLength={32}
      maxLength={256}
      label={t(label)}
      hint={t(creating ? 'channels.admin.form.pluginSecretHint' : keep)}
      required={creating}
    />
  );
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      {secret(
        'signing_secret',
        'channels.admin.form.signingSecret',
        'channels.admin.form.keepHint',
      )}
      {secret(
        'webhook_secret',
        'channels.admin.form.webhookSecret',
        'channels.admin.form.webhookKeepHint',
      )}
    </fieldset>
  );
}

/** Write-only key; on edit both stay as stored when the key is left empty. */
function SmsCredentials({ creating }: { creating: boolean }) {
  const t = useT();
  const hint = creating ? 'channels.admin.form.apiKeyHint' : 'channels.admin.form.smsKeepHint';
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <Input
        name="api_key"
        type="password"
        autoComplete="new-password"
        dir="ltr"
        label={t('channels.admin.form.apiKey')}
        hint={t(hint)}
        required={creating}
      />
      <Input
        name="line_number"
        dir="ltr"
        inputMode="numeric"
        pattern="\+?[0-9]{4,20}"
        label={t('channels.admin.form.lineNumber')}
        required={creating}
      />
    </fieldset>
  );
}

interface CredentialsProps {
  provider: Provider;
  creating: boolean;
  smsPresets: SmsPresetChoice[];
}

function Credentials({ provider, creating, smsPresets }: CredentialsProps) {
  const t = useT();
  if (provider === 'plugin') return <PluginSecrets creating={creating} />;
  if (provider === 'kavenegar') return <SmsCredentials creating={creating} />;
  if (provider === 'sms_http')
    return <SmsPanelCredentials creating={creating} presets={smsPresets} />;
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
  return <MailCredentials creating={creating} />;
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

function PluginPicker({ plugins }: { plugins: AdapterPlugin[] }) {
  const t = useT();
  const [plugin, setPlugin] = useState(plugins[0]?.id ?? '');
  if (plugins.length === 0)
    return <p className="text-sm text-danger-600">{t('channels.admin.form.noPlugins')}</p>;
  return (
    <SelectField
      name="plugin_id"
      label={t('channels.admin.form.plugin')}
      value={plugin}
      dir="ltr"
      options={plugins.map((item) => ({ value: item.id, label: `${item.name} (${item.id})` }))}
      onChange={setPlugin}
    />
  );
}

function General(props: {
  account?: ChannelAccount | undefined;
  provider: Provider;
  plugins: AdapterPlugin[];
  pick: (p: Provider) => void;
}) {
  const t = useT();
  const { account, provider } = props;
  const picking = !account && provider === 'plugin';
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
      {picking ? <PluginPicker plugins={props.plugins} /> : null}
      <Input
        name="display_name"
        label={t('channels.admin.form.name')}
        defaultValue={account?.display_name}
        required
      />
      {fixedMode(provider) ? null : <ModeField initial={account?.mode ?? 'webhook'} />}
    </fieldset>
  );
}

interface AccountFormProps {
  account?: ChannelAccount | undefined;
  plugins: AdapterPlugin[];
  smsPresets: SmsPresetChoice[];
}

export function AccountForm({ account, plugins, smsPresets }: AccountFormProps) {
  const t = useT();
  const [provider, setProvider] = useState<Provider>(account?.provider ?? 'bale');
  const [outcome, setOutcome] = useState<AccountOutcome>();
  const [pending, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const submit = (data: FormData) =>
    startTransition(async () => {
      setOutcome(await settled(saveAccount(account?.id ?? null, provider, data)));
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
      <General account={account} provider={provider} plugins={plugins} pick={setProvider} />
      <Credentials provider={provider} creating={!account} smsPresets={smsPresets} />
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
