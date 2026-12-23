'use client';
// T-531: the fields of an admin-defined SMS panel (`sms_http`): a ready panel or a custom one, the
// secrets that panel needs, the sending line and the advanced JSON template filled in from the
// chosen panel (any edit makes it custom). Secrets are write-only and every change of the panel,
// line or template sends them again with the whole definition.
import type { MessageKey } from '@lavin/i18n';
import { Input } from '@lavin/ui';
import { useId, useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { SMS_SECRET_FIELDS, type SmsPresetChoice } from './sms-panel-model.ts';

const SECRET_LABEL: Record<string, MessageKey> = {
  api_key: 'channels.admin.form.panelApiKey',
  username: 'channels.admin.form.username',
  password: 'channels.admin.form.panelPassword',
};

function TemplateField(props: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  const id = useId();
  return (
    <div className="flex flex-col gap-1 sm:col-span-2">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t('channels.admin.form.smsTemplate')}
      </label>
      <textarea
        id={id}
        name="sms_template"
        dir="ltr"
        spellCheck={false}
        rows={12}
        maxLength={20000}
        aria-describedby={`${id}-hint`}
        className="rounded-control border border-line bg-surface p-2 font-mono text-sm"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <p id={`${id}-hint`} className="text-sm text-muted">
        {t('channels.admin.form.smsTemplateHint')}
      </p>
    </div>
  );
}

/** The secrets the chosen panel needs (all three for a custom one), write-only. */
function SecretInputs(props: { names: readonly string[]; creating: boolean; required: boolean }) {
  const t = useT();
  const hint = props.creating
    ? 'channels.admin.form.panelSecretHint'
    : 'channels.admin.form.panelKeepHint';
  return props.names.map((name) => (
    <Input
      key={name}
      name={name}
      type={name === 'username' ? 'text' : 'password'}
      autoComplete={name === 'username' ? 'off' : 'new-password'}
      dir="ltr"
      label={t(SECRET_LABEL[name] ?? 'channels.admin.form.panelApiKey')}
      hint={t(hint)}
      required={props.required}
    />
  ));
}

interface SmsPanelProps {
  creating: boolean;
  presets: SmsPresetChoice[];
}

/** The chosen panel and its template: picking a panel loads its template, editing it makes the
 * panel custom. */
function usePanel(presets: SmsPresetChoice[]) {
  const [preset, setPreset] = useState(presets[0]?.id ?? 'custom');
  const [template, setTemplate] = useState(presets[0]?.template ?? '');
  const [edited, setEdited] = useState(false);
  const pick = (value: string) => {
    setPreset(value);
    setEdited(false);
    const next = presets.find((item) => item.id === value);
    if (next) setTemplate(next.template);
  };
  const edit = (value: string) => {
    setTemplate(value);
    setEdited(true);
  };
  const chosen = presets.find((item) => item.id === preset);
  return { preset, sent: edited ? 'custom' : preset, chosen, template, pick, edit };
}

export function SmsPanelCredentials({ creating, presets }: SmsPanelProps) {
  const t = useT();
  const panel = usePanel(presets);
  const options = [...presets.map((item) => item.id), 'custom'].map((value) => ({
    value,
    label: t(`channels.admin.sms.preset.${value}` as MessageKey),
  }));
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <SelectField
        label={t('channels.admin.form.smsPreset')}
        value={panel.preset}
        options={options}
        onChange={panel.pick}
      />
      <input type="hidden" name="sms_preset" value={panel.sent} />
      <Input
        name="line_number"
        dir="ltr"
        inputMode="numeric"
        pattern="\+?[0-9]{3,20}"
        label={t('channels.admin.form.lineNumber')}
        required={creating}
      />
      <SecretInputs
        names={panel.chosen?.secrets ?? SMS_SECRET_FIELDS}
        creating={creating}
        required={creating && Boolean(panel.chosen)}
      />
      <TemplateField value={panel.template} onChange={panel.edit} />
      {panel.preset === 'payamak_panel' ? (
        <p className="text-sm text-muted sm:col-span-2">
          {t('channels.admin.form.payamakWebhookHint')}
        </p>
      ) : null}
    </fieldset>
  );
}
