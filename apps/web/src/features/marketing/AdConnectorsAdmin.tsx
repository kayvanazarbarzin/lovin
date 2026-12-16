'use client';
// Ad platform connectors (T-508) for the system admin: per ad account a health card (state, last
// successful pull, figures through, failures, next attempt) and the connector's form — on/off,
// the definition as JSON and the write-only secrets — with a test pull that saves nothing.
import { formatDate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { saveConnector, testConnector } from '../../app/(app)/admin/ads/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  AD_SECRETS,
  definitionText,
  detailText,
  healthKey,
  testText,
  type AdConnectorItem,
  type AdSecret,
} from './ad-connector-model.ts';
import { FormShell, useAction } from './FormShell.tsx';

const SECRET_LABEL = {
  api_key: 'adConnectors.form.apiKey',
  username: 'adConnectors.form.username',
  password: 'adConnectors.form.password',
} as const;

function useDates() {
  const locale = useLocale();
  return {
    at: (iso: string) => formatDate(new Date(iso), { locale, withTime: true }),
    day: (iso: string) => formatDate(new Date(`${iso}T12:00:00Z`), { locale, timeZone: 'UTC' }),
  };
}

function HealthCard({ item }: { item: AdConnectorItem }) {
  const t = useT();
  const dates = useDates();
  const state = item.connector;
  const lines = [
    state && !state.enabled ? t('adConnectors.state.off') : null,
    state?.health_detail ? detailText(state.health_detail, t) : null,
    state?.pulled_at ? t('adConnectors.state.lastPull', { at: dates.at(state.pulled_at) }) : null,
    state?.synced_through
      ? t('adConnectors.state.syncedThrough', { day: dates.day(state.synced_through) })
      : null,
    state?.failures ? t('adConnectors.state.failures', { count: state.failures }) : null,
    state?.retry_at ? t('adConnectors.state.retryAt', { at: dates.at(state.retry_at) }) : null,
    item.definition?.secrets_set.length
      ? t('adConnectors.state.secretsSet', { names: item.definition.secrets_set.join('، ') })
      : null,
  ].filter((line): line is string => line !== null);
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="connector-health">
      <span data-health={state?.health ?? 'none'} className="font-medium text-ink">
        {t(healthKey(state))}
      </span>
      {lines.map((line) => (
        <span key={line} className="text-muted">
          {line}
        </span>
      ))}
    </div>
  );
}

function DefinitionField(props: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  const id = useId();
  return (
    <div className="flex flex-col gap-1 md:col-span-2">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t('adConnectors.form.definition')}
      </label>
      <textarea
        id={id}
        dir="ltr"
        rows={14}
        maxLength={20000}
        aria-describedby={`${id}-hint`}
        className="rounded-control border border-line bg-surface p-2 font-mono text-sm"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <p id={`${id}-hint`} className="text-sm text-muted">
        {t('adConnectors.form.definitionHint')}
      </p>
    </div>
  );
}

function useConnectorForm(item: AdConnectorItem) {
  const t = useT();
  const router = useRouter();
  const action = useAction();
  const [enabled, setEnabled] = useState(item.connector?.enabled ?? false);
  const [definition, setDefinition] = useState(() => definitionText(item));
  const [secrets, setSecrets] = useState<Partial<Record<AdSecret, string>>>({});
  const save = () =>
    void action.run(
      () => saveConnector(item.id, { enabled, definition, secrets }),
      () => {
        setSecrets({});
        action.setNotice(t('adConnectors.form.saved'));
        router.refresh();
      },
    );
  const setSecret = (name: AdSecret, value: string) =>
    setSecrets((current) => ({ ...current, [name]: value }));
  return { action, enabled, setEnabled, definition, setDefinition, secrets, setSecret, save };
}

function TestButton({
  item,
  onResult,
}: {
  item: AdConnectorItem;
  onResult: (text: string) => void;
}) {
  const t = useT();
  const dates = useDates();
  const action = useAction();
  const run = () =>
    void action.run(
      () => testConnector(item.id),
      (result) => onResult(testText(result, t, dates.day)),
    );
  return (
    <div className="flex flex-col gap-1">
      <Button type="button" variant="secondary" disabled={action.busy} onClick={run}>
        {t('adConnectors.form.test')}
      </Button>
      <p role="status" aria-live="polite">
        {action.notice}
      </p>
    </div>
  );
}

function ConnectorEditor({ item }: { item: AdConnectorItem }) {
  const t = useT();
  const form = useConnectorForm(item);
  const [result, setResult] = useState('');
  return (
    <FormShell
      label={t('adConnectors.form.label', { name: item.name })}
      submit={t('adConnectors.form.save')}
      busy={form.action.busy}
      notice={form.action.notice}
      onSubmit={form.save}
    >
      <label className="flex items-center gap-2 text-sm md:col-span-2">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(event) => form.setEnabled(event.target.checked)}
        />
        {t('adConnectors.form.enabled')}
      </label>
      <DefinitionField value={form.definition} onChange={form.setDefinition} />
      {AD_SECRETS.map((name) => (
        <Input
          key={name}
          type={name === 'username' ? 'text' : 'password'}
          autoComplete={name === 'username' ? 'off' : 'new-password'}
          dir="ltr"
          label={t(SECRET_LABEL[name])}
          hint={t('adConnectors.form.secretHint')}
          value={form.secrets[name] ?? ''}
          onChange={(event) => form.setSecret(name, event.target.value)}
        />
      ))}
      {item.connector ? <TestButton item={item} onResult={setResult} /> : null}
      {result ? <p className="text-sm md:col-span-2">{result}</p> : null}
    </FormShell>
  );
}

export function AdConnectorsAdmin({ items }: { items: AdConnectorItem[] }) {
  const t = useT();
  if (!items.length) return <p className="text-sm text-muted">{t('adConnectors.empty')}</p>;
  return (
    <ul className="flex flex-col gap-6">
      {items.map((item) => (
        <li key={item.id} className="flex flex-col gap-3" data-account={item.external_id}>
          <h2 className="text-lg font-semibold">
            {item.name}{' '}
            <span dir="ltr" className="text-sm font-normal text-muted">
              {item.platform} · {item.external_id} · {item.currency}
            </span>
          </h2>
          <HealthCard item={item} />
          <ConnectorEditor item={item} />
        </li>
      ))}
    </ul>
  );
}
