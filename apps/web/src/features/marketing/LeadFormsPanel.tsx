'use client';
// Lead capture forms of a campaign (T-326 over T-321): each form with its public address and
// fields, and for editors a builder — title, consent text and per field off/optional/required.
// Submissions become leads with the campaign, UTM and consent (the API's intake).
import type { MessageKey } from '@lavin/i18n';
import { Input } from '@lavin/ui';
import { useState } from 'react';
import { addLeadForm } from '../../app/(app)/marketing/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import type { LeadForm, LeadFormForm } from './campaign-model.ts';
import { FormShell, useAction } from './FormShell.tsx';
import { FIELD_NAMES } from './lead-form-model.ts';

export interface LeadFormsPanelProps {
  campaignId: string;
  forms: LeadForm[];
  canEdit: boolean;
  onDone: () => void;
}

const fieldKey = (name: string) => `leadForm.field.${name}` as MessageKey;
const blank = (): LeadFormForm => ({
  title: '',
  consent_text: '',
  fields: { full_name: 'required', phone: 'required' },
});

function FieldChoices({
  form,
  setForm,
}: {
  form: LeadFormForm;
  setForm: (form: LeadFormForm) => void;
}) {
  const t = useT();
  const choices = (['off', 'optional', 'required'] as const).map((value) => ({
    value,
    label: t(`marketing.form.choice.${value}`),
  }));
  return (
    <fieldset className="grid gap-3 md:col-span-2 md:grid-cols-4">
      <legend className="text-sm font-medium">{t('marketing.form.fields')}</legend>
      {FIELD_NAMES.map((name) => (
        <SelectField
          key={name}
          label={t(fieldKey(name))}
          value={form.fields[name] ?? 'off'}
          options={choices}
          onChange={(value) =>
            setForm({ ...form, fields: { ...form.fields, [name]: value as 'off' } })
          }
        />
      ))}
    </fieldset>
  );
}

function NewLeadForm({ campaignId, onDone }: Pick<LeadFormsPanelProps, 'campaignId' | 'onDone'>) {
  const t = useT();
  const [form, setForm] = useState(blank);
  const action = useAction();
  const save = () =>
    action.run(
      () => addLeadForm(campaignId, form),
      () => {
        setForm(blank());
        onDone();
      },
    );
  return (
    <FormShell
      label={t('marketing.form.new')}
      submit={t('marketing.form.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <Input
        label={t('marketing.form.title')}
        required
        maxLength={200}
        value={form.title}
        onChange={(event) => setForm({ ...form, title: event.target.value })}
      />
      <TextAreaField
        label={t('marketing.form.consent')}
        maxLength={2000}
        value={form.consent_text}
        onChange={(value) => setForm({ ...form, consent_text: value })}
      />
      <FieldChoices form={form} setForm={setForm} />
    </FormShell>
  );
}

function LeadFormItem({ form }: { form: LeadForm }) {
  const t = useT();
  const fields = form.fields
    .map(
      (field) => `${t(fieldKey(field.name))}${field.required ? '' : ` ${t('leadForm.optional')}`}`,
    )
    .join('، ');
  return (
    <li
      data-testid="lead-form"
      className="flex flex-col gap-1 rounded-control border border-line p-3"
    >
      <p className="font-semibold" dir="auto">
        {form.title} ·{' '}
        {t(form.status === 'closed' ? 'marketing.form.closed' : 'marketing.form.active')}
      </p>
      <a href={`/f/${form.code}`} dir="ltr" className="text-sm text-brand-700 underline">
        {`/f/${form.code}`}
      </a>
      <p className="text-sm text-muted">{fields}</p>
    </li>
  );
}

export function LeadFormsPanel(props: LeadFormsPanelProps) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="forms-heading">
      <h2 id="forms-heading" className="text-lg font-semibold">
        {t('marketing.form.list')}
      </h2>
      {props.forms.length === 0 ? (
        <p>{t('marketing.form.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('marketing.form.list')}>
          {props.forms.map((form) => (
            <LeadFormItem key={form.id} form={form} />
          ))}
        </ul>
      )}
      {props.canEdit ? <NewLeadForm campaignId={props.campaignId} onDone={props.onDone} /> : null}
    </section>
  );
}
