'use client';
// The 13 Brand Core sections as one form. Saving always creates a new draft version (the source
// version is never changed) and is offered only once the form differs from its source; lists take
// one item per line, a colour "#RRGGBB name".
import type { MessageKey, Translate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import {
  FIELDS,
  fromForm,
  ITEM_MAX,
  LIST_FIELDS,
  TEXT_FIELDS,
  TEXT_MAX,
  type CoreForm,
  type FieldKey,
} from './brand-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { useUnsavedWarning } from '../shell/useUnsaved.ts';

export interface CoreEditorProps {
  initial: CoreForm;
  /** The version the form started from; null = empty form. */
  sourceNumber: number | null;
  editable: boolean;
  busy: boolean;
  onSave: (form: CoreForm) => void;
}

export const fieldLabel = (field: FieldKey, t: Translate) =>
  t(`brand.field.${field}` as MessageKey);

interface FieldsProps {
  form: CoreForm;
  editable: boolean;
  onChange: (field: FieldKey, value: string) => void;
}

function Fields({ form, editable, onChange }: FieldsProps) {
  const t = useT();
  const area = (field: FieldKey, maxLength: number) => (
    <TextAreaField
      key={field}
      label={fieldLabel(field, t)}
      maxLength={maxLength}
      readOnly={!editable}
      value={form[field]}
      onChange={(value) => onChange(field, value)}
    />
  );
  return (
    <>
      {TEXT_FIELDS.map((field) => area(field, TEXT_MAX))}
      <Input
        label={fieldLabel('logo_asset_id', t)}
        hint={t('brand.core.logoHint')}
        dir="ltr"
        maxLength={36}
        readOnly={!editable}
        value={form.logo_asset_id}
        onChange={(event) => onChange('logo_asset_id', event.target.value)}
      />
      <p className="text-sm text-muted">{t('brand.core.listHint')}</p>
      {LIST_FIELDS.map((field) => area(field, 50 * (ITEM_MAX + 1)))}
    </>
  );
}

const sourceText = (number: number | null, t: Translate) =>
  number === null ? t('brand.core.fromEmpty') : t('brand.core.fromVersion', { version: number });

export function CoreEditor(props: CoreEditorProps) {
  const t = useT();
  const [form, setForm] = useState(props.initial);
  const [invalid, setInvalid] = useState<FieldKey | null>(null);
  const changed = FIELDS.some((field) => form[field] !== props.initial[field]);
  useUnsavedWarning(changed);
  return (
    <form
      aria-label={t('brand.core.editor')}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = fromForm(form);
        setInvalid(parsed.ok ? null : parsed.field);
        if (parsed.ok) props.onSave(form);
      }}
    >
      <h2>{t('brand.core.editor')}</h2>
      <p className="text-sm text-muted">{sourceText(props.sourceNumber, t)}</p>
      <Fields
        form={form}
        editable={props.editable}
        onChange={(field, value) => setForm((current) => ({ ...current, [field]: value }))}
      />
      {invalid ? (
        <p role="alert" className="text-danger-600">
          {t('brand.core.invalid', { field: fieldLabel(invalid, t) })}
        </p>
      ) : null}
      {props.editable ? (
        <div>
          <Button type="submit" disabled={props.busy || !changed}>
            {t('brand.core.save')}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
