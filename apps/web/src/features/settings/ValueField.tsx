'use client';
import { Input, Select } from '@lavin/ui';
import { useId } from 'react';
import { AssignmentRulesField, rulesOf } from './AssignmentRulesField.tsx';
import type { Setting } from './value.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

interface Props {
  setting: Setting;
  draft: string;
  onChange: (draft: string) => void;
  error?: string | undefined;
  disabled?: boolean;
}

const LTR_TYPES = new Set(['url', 'duration', 'secret_ref', 'int']);
/** Settings whose labels may be written in two languages (T-352). */
const LABELLED_KEYS = new Set([
  'crm.pipelines',
  'crm.customer_types',
  'crm.customer_tiers',
  'crm.industries',
  'bpm.task_forms',
  'inbox.canned_replies',
]);

function JsonField({ setting, draft, onChange, error, disabled }: Props) {
  const t = useT();
  const id = useId();
  const labelled = LABELLED_KEYS.has(setting.key);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t('settings.field.value')}
      </label>
      <textarea
        id={id}
        dir="ltr"
        spellCheck={false}
        rows={12}
        value={draft}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [labelled ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') ||
          undefined
        }
        className="rounded-control border border-line bg-surface p-3 font-mono text-sm text-ink"
      />
      {labelled ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {t('settings.field.labelsHint')}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-danger-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function BoolField({ draft, onChange, disabled }: Omit<Props, 'setting'>) {
  const t = useT();
  return (
    <label className="flex items-center gap-2 text-sm text-ink">
      <input
        type="checkbox"
        checked={draft === 'true'}
        onChange={(event) => onChange(String(event.target.checked))}
        disabled={disabled}
        className="size-4"
      />
      {t('settings.field.enabled')}
    </label>
  );
}

/** Choices given by the page; a stored value that is no longer offered stays visible as itself. */
function choicesOf(setting: Setting, draft: string) {
  const choices = setting.choices ?? [];
  const known = !draft || choices.some((choice) => choice.value === draft);
  return known ? choices : [...choices, { value: draft, label: draft }];
}

/** The input for one value type; generated from the setting definition. */
export function ValueField({ setting, ...field }: Props) {
  const t = useT();
  const locale = useLocale();
  const type = setting.value_type;
  const rules = setting.assignment ? rulesOf(field.draft) : null;
  if (setting.assignment && rules) {
    const disabled = field.disabled ?? false;
    const editor = { rules, choices: setting.assignment, onChange: field.onChange, disabled };
    return <AssignmentRulesField {...editor} />;
  }
  if (type === 'json') return <JsonField setting={setting} {...field} />;
  if (type === 'bool') return <BoolField {...field} />;
  const disabled = field.disabled ?? false;
  if (type === 'enum' || setting.choices) {
    const options = setting.choices
      ? choicesOf(setting, field.draft)
      : (setting.options ?? []).map((value) => ({ value, label: value }));
    const label = t('settings.field.value');
    const select = { label, options, value: field.draft, onValueChange: field.onChange, disabled };
    return <Select {...select} locale={locale} />;
  }
  const secret = type === 'secret_ref';
  return (
    <Input
      label={t(secret ? 'settings.field.secretName' : 'settings.field.value')}
      {...(secret ? { hint: t('settings.field.secretHint') } : {})}
      {...(field.error ? { error: field.error } : {})}
      value={field.draft}
      onChange={(event) => field.onChange(event.target.value)}
      disabled={disabled}
      dir={LTR_TYPES.has(type) ? 'ltr' : 'auto'}
      {...(type === 'int' ? { inputMode: 'numeric' as const } : {})}
    />
  );
}
