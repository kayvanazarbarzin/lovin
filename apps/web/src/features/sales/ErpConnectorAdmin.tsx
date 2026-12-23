'use client';
// ERP connector (T-509) for the system admin: a health card (state, last successful sync, live
// records per entity, failures, next attempt) and the connector's form — on/off, the interval, the
// definition as JSON and the write-only secrets — with a test that reads first pages and saves
// nothing.
import { formatDate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { saveErpConnector, testErpConnector } from '../../app/(app)/admin/erp/actions.ts';
import { FormShell, useAction } from '../marketing/FormShell.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  definitionText,
  detailText,
  ERP_SECRETS,
  healthKey,
  testText,
  type ErpConnectorView,
  type ErpSecret,
} from './erp-connector-model.ts';

const SECRET_LABEL = {
  api_key: 'erpConnector.form.apiKey',
  username: 'erpConnector.form.username',
  password: 'erpConnector.form.password',
} as const;

function HealthCard({ view }: { view: ErpConnectorView }) {
  const t = useT();
  const locale = useLocale();
  const at = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  const state = view.connector;
  const lines = [
    state && !state.enabled ? t('erpConnector.state.off') : null,
    state ? t('erpConnector.state.interval', { minutes: state.interval_minutes }) : null,
    state?.health_detail ? detailText(state.health_detail, t) : null,
    state?.synced_at ? t('erpConnector.state.lastSync', { at: at(state.synced_at) }) : null,
    t('erpConnector.state.records', view.records),
    state?.failures ? t('erpConnector.state.failures', { count: state.failures }) : null,
    state?.retry_at ? t('erpConnector.state.retryAt', { at: at(state.retry_at) }) : null,
    view.definition?.secrets_set.length
      ? t('erpConnector.state.secretsSet', { names: view.definition.secrets_set.join('، ') })
      : null,
  ].filter((line): line is string => line !== null);
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="erp-health">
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
        {t('erpConnector.form.definition')}
      </label>
      <textarea
        id={id}
        dir="ltr"
        spellCheck={false}
        rows={18}
        maxLength={40000}
        aria-describedby={`${id}-hint`}
        className="rounded-control border border-line bg-surface p-2 font-mono text-sm"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <p id={`${id}-hint`} className="text-sm text-muted">
        {t('erpConnector.form.definitionHint')}
      </p>
    </div>
  );
}

function useErpForm(view: ErpConnectorView) {
  const t = useT();
  const router = useRouter();
  const action = useAction();
  const [enabled, setEnabled] = useState(view.connector?.enabled ?? false);
  const [interval, setIntervalText] = useState(String(view.connector?.interval_minutes ?? 15));
  const [definition, setDefinition] = useState(() => definitionText(view));
  const [secrets, setSecrets] = useState<Partial<Record<ErpSecret, string>>>({});
  const save = () =>
    void action.run(
      () => saveErpConnector({ enabled, interval, definition, secrets }),
      () => {
        setSecrets({});
        action.setNotice(t('erpConnector.form.saved'));
        router.refresh();
      },
    );
  const setSecret = (name: ErpSecret, value: string) =>
    setSecrets((current) => ({ ...current, [name]: value }));
  const fields = { enabled, setEnabled, interval, setIntervalText, definition, setDefinition };
  return { action, ...fields, secrets, setSecret, save };
}

function TestButton({ onResult }: { onResult: (text: string) => void }) {
  const t = useT();
  const action = useAction();
  const run = () =>
    void action.run(
      () => testErpConnector(),
      (result) => onResult(testText(result, t)),
    );
  return (
    <div className="flex flex-col gap-1">
      <Button type="button" variant="secondary" disabled={action.busy} onClick={run}>
        {t('erpConnector.form.test')}
      </Button>
      <p role="status" aria-live="polite">
        {action.notice}
      </p>
    </div>
  );
}

function SecretFields(props: {
  values: Partial<Record<ErpSecret, string>>;
  onChange: (name: ErpSecret, value: string) => void;
}) {
  const t = useT();
  return ERP_SECRETS.map((name) => (
    <Input
      key={name}
      type={name === 'username' ? 'text' : 'password'}
      autoComplete={name === 'username' ? 'off' : 'new-password'}
      dir="ltr"
      label={t(SECRET_LABEL[name])}
      hint={t('erpConnector.form.secretHint')}
      value={props.values[name] ?? ''}
      onChange={(event) => props.onChange(name, event.target.value)}
    />
  ));
}

function ErpEditor({ view }: { view: ErpConnectorView }) {
  const t = useT();
  const form = useErpForm(view);
  const [result, setResult] = useState('');
  return (
    <FormShell
      label={t('erpConnector.form.label')}
      submit={t('erpConnector.form.save')}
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
        {t('erpConnector.form.enabled')}
      </label>
      <Input
        type="number"
        min={5}
        max={1440}
        dir="ltr"
        label={t('erpConnector.form.interval')}
        hint={t('erpConnector.form.intervalHint')}
        value={form.interval}
        onChange={(event) => form.setIntervalText(event.target.value)}
      />
      <DefinitionField value={form.definition} onChange={form.setDefinition} />
      <SecretFields values={form.secrets} onChange={form.setSecret} />
      {view.connector ? <TestButton onResult={setResult} /> : null}
      {result ? <p className="text-sm md:col-span-2">{result}</p> : null}
    </FormShell>
  );
}

export function ErpConnectorAdmin({ view }: { view: ErpConnectorView }) {
  return (
    <section className="flex flex-col gap-3">
      <HealthCard view={view} />
      <ErpEditor view={view} />
    </section>
  );
}
