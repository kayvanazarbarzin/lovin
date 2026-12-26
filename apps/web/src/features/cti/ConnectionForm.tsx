'use client';
// Add/edit form of a PBX connection (T-219). Saving creates a pending version; the secrets typed
// here are sent once and the inputs are cleared, the API never returns them. T-552: the driver is
// Asterisk AMI or a plugin enabled with a PBX adapter (picked on create; its address comes from
// the plugin), with an events and an optional control secret shared with the plugin. T-530: a
// Grandstream UCM takes an address and two API users like AMI; it has no dialplan contexts.
import { Button, Input } from '@lavin/ui';
import { useRef, useState, useTransition } from 'react';
import { saveConnection } from '../../app/(app)/admin/cti/actions.ts';
import { settled } from '../../lib/settled.ts';
import type { AdapterPlugin } from '../channels/account-model.ts';
import { SelectField } from '../shell/SelectField.tsx';
import {
  ctiOutcomeMessage,
  FORM_DRIVERS,
  formDriver,
  type Connection,
  type CtiOutcome,
  type FormDriver,
} from './connection-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

function RemoveControl() {
  const t = useT();
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" name="remove_control" />
      {t('cti.form.removeControl')}
    </label>
  );
}

function Accounts({ creating, hasControl }: { creating: boolean; hasControl: boolean }) {
  const t = useT();
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <p className="text-sm text-muted sm:col-span-2">{t('cti.form.secretHint')}</p>
      <Input name="events_username" label={t('cti.form.eventsUser')} required={creating} />
      <Input
        name="events_secret"
        type="password"
        autoComplete="new-password"
        label={t('cti.form.eventsSecret')}
        required={creating}
      />
      <Input name="control_username" label={t('cti.form.controlUser')} />
      <Input
        name="control_secret"
        type="password"
        autoComplete="new-password"
        label={t('cti.form.controlSecret')}
      />
      {hasControl ? <RemoveControl /> : null}
    </fieldset>
  );
}

/** A plugin's secrets: 32–256 printable characters, the same values as set in the plugin. */
function PluginSecrets({ creating, hasControl }: { creating: boolean; hasControl: boolean }) {
  const t = useT();
  const secret = { type: 'password', autoComplete: 'new-password', dir: 'ltr' } as const;
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <p className="text-sm text-muted sm:col-span-2">{t('cti.form.pluginSecretHint')}</p>
      <Input
        {...secret}
        name="events_secret"
        minLength={32}
        maxLength={256}
        label={t('cti.form.pluginEventsSecret')}
        required={creating}
      />
      <Input
        {...secret}
        name="control_secret"
        minLength={32}
        maxLength={256}
        label={t('cti.form.pluginControlSecret')}
      />
      {hasControl ? <RemoveControl /> : null}
    </fieldset>
  );
}

function PluginPicker({ plugins }: { plugins: AdapterPlugin[] }) {
  const t = useT();
  const [plugin, setPlugin] = useState(plugins[0]?.id ?? '');
  if (plugins.length === 0)
    return <p className="text-sm text-danger-600">{t('cti.form.noPlugins')}</p>;
  return (
    <SelectField
      name="plugin_id"
      label={t('cti.form.plugin')}
      value={plugin}
      dir="ltr"
      options={plugins.map((item) => ({ value: item.id, label: `${item.name} (${item.id})` }))}
      onChange={setPlugin}
    />
  );
}

interface AddressProps {
  connection?: Connection | undefined;
  ucm: boolean;
}

function AmiAddress({ connection, ucm }: AddressProps) {
  const t = useT();
  return (
    <>
      {ucm ? <p className="text-sm text-muted sm:col-span-2">{t('cti.form.ucmHint')}</p> : null}
      <Input
        name="host"
        label={t(ucm ? 'cti.form.ucmHost' : 'cti.form.host')}
        defaultValue={connection?.host}
        required
      />
      <Input
        name="port"
        type="number"
        min={1}
        max={65535}
        label={t(ucm ? 'cti.form.ucmPort' : 'cti.form.port')}
        defaultValue={connection?.port ?? (ucm ? 8089 : 5038)}
        required
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="tls" defaultChecked={connection?.tls ?? true} />
        {t('cti.form.tls')}
      </label>
    </>
  );
}

function Contexts({ connection, ucm }: AddressProps) {
  const t = useT();
  const timezone = (
    <Input
      name="timezone"
      label={t('cti.form.timezone')}
      defaultValue={connection?.timezone ?? 'Asia/Tehran'}
    />
  );
  if (ucm) return timezone;
  return (
    <>
      {timezone}
      <Input
        name="inbound_contexts"
        label={t('cti.form.inboundContexts')}
        defaultValue={connection?.inbound_contexts.join(', ')}
      />
      <Input
        name="outbound_context"
        label={t('cti.form.outboundContext')}
        defaultValue={connection?.outbound_context ?? 'from-internal'}
      />
    </>
  );
}

interface EndpointProps {
  connection?: Connection | undefined;
  driver: FormDriver;
  plugins: AdapterPlugin[];
  pick: (driver: FormDriver) => void;
}

function Endpoint({ connection, driver, plugins, pick }: EndpointProps) {
  const t = useT();
  const options = FORM_DRIVERS.map((value) => ({ value, label: t(`cti.driver.${value}`) }));
  const ucm = driver === 'ucm';
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      {connection ? (
        <input type="hidden" name="driver" value={driver} />
      ) : (
        <SelectField
          name="driver"
          label={t('cti.form.driver')}
          value={driver}
          options={options}
          onChange={(value) => pick(FORM_DRIVERS.find((item) => item === value) ?? 'ami')}
        />
      )}
      <Input name="name" label={t('cti.form.name')} defaultValue={connection?.name} required />
      {driver === 'plugin' ? null : <AmiAddress key={driver} connection={connection} ucm={ucm} />}
      {driver === 'plugin' && !connection ? <PluginPicker plugins={plugins} /> : null}
      <Contexts connection={connection} ucm={ucm} />
    </fieldset>
  );
}

interface ConnectionFormProps {
  connection?: Connection | undefined;
  plugins: AdapterPlugin[];
}

export function ConnectionForm({ connection, plugins }: ConnectionFormProps) {
  const t = useT();
  const [driver, setDriver] = useState(formDriver(connection?.driver));
  const [outcome, setOutcome] = useState<CtiOutcome>();
  const [pending, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const secrets = { creating: !connection, hasControl: connection?.has_control_account ?? false };
  return (
    <form
      ref={form}
      aria-label={connection ? connection.name : t('cti.admin.add')}
      className="flex flex-col gap-4 rounded-control border border-line bg-surface p-6"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await settled(saveConnection(connection?.id ?? null, data));
          setOutcome(result);
          for (const name of ['events_secret', 'control_secret'])
            form.current?.querySelectorAll<HTMLInputElement>(`[name=${name}]`).forEach((input) => {
              input.value = '';
            });
        });
      }}
    >
      <Endpoint connection={connection} driver={driver} plugins={plugins} pick={setDriver} />
      {driver === 'plugin' ? <PluginSecrets {...secrets} /> : <Accounts {...secrets} />}
      <div>
        <Button type="submit" disabled={pending}>
          {t('cti.form.save')}
        </Button>
      </div>
      <p role="status" className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}>
        {outcome ? ctiOutcomeMessage(outcome, t) : null}
      </p>
    </form>
  );
}
