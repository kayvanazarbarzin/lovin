'use client';
// Add/edit form of a PBX connection (T-219). Saving creates a pending version; the secrets typed
// here are sent once and the inputs are cleared, the API never returns them.
import { Button, Input } from '@lavin/ui';
import { useRef, useState, useTransition } from 'react';
import { saveConnection } from '../../app/(app)/admin/cti/actions.ts';
import { ctiOutcomeMessage, type Connection, type CtiOutcome } from './connection-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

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
      {hasControl ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="remove_control" />
          {t('cti.form.removeControl')}
        </label>
      ) : null}
    </fieldset>
  );
}

function Endpoint({ connection }: { connection?: Connection | undefined }) {
  const t = useT();
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <Input name="name" label={t('cti.form.name')} defaultValue={connection?.name} required />
      <Input name="host" label={t('cti.form.host')} defaultValue={connection?.host} required />
      <Input
        name="port"
        type="number"
        min={1}
        max={65535}
        label={t('cti.form.port')}
        defaultValue={connection?.port ?? 5038}
        required
      />
      <Input
        name="timezone"
        label={t('cti.form.timezone')}
        defaultValue={connection?.timezone ?? 'Asia/Tehran'}
      />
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
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="tls" defaultChecked={connection?.tls ?? true} />
        {t('cti.form.tls')}
      </label>
    </fieldset>
  );
}

export function ConnectionForm({ connection }: { connection?: Connection | undefined }) {
  const t = useT();
  const [outcome, setOutcome] = useState<CtiOutcome>();
  const [pending, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={form}
      aria-label={connection ? connection.name : t('cti.admin.add')}
      className="flex flex-col gap-4 rounded-control border border-line bg-surface p-6"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await saveConnection(connection?.id ?? null, data);
          setOutcome(result);
          for (const name of ['events_secret', 'control_secret'])
            form.current?.querySelectorAll<HTMLInputElement>(`[name=${name}]`).forEach((input) => {
              input.value = '';
            });
        });
      }}
    >
      <Endpoint connection={connection} />
      <Accounts creating={!connection} hasControl={connection?.has_control_account ?? false} />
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
