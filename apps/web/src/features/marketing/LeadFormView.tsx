'use client';
// The public lead form (T-321): the fields the campaign's form asks for, its consent text as a
// checkbox (never ticked in advance), and a thank-you note once the API has the submission.
import { Button, Input } from '@lavin/ui';
import { submitLeadForm } from '../../app/f/[code]/actions.ts';
import { useFormAction } from '../../lib/use-form-action.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { errorKey, type PublicLeadForm, type SubmitState } from './lead-form-model.ts';

const INPUT_TYPES = { full_name: 'text', phone: 'tel', email: 'email', company_name: 'text' };
const AUTOCOMPLETE = {
  full_name: 'name',
  phone: 'tel',
  email: 'email',
  company_name: 'organization',
};

interface Props {
  code: string;
  idempotencyKey: string;
  utm: Record<string, string>;
  form: Pick<PublicLeadForm, 'title' | 'fields' | 'consent_text'>;
}

function FieldInputs({ fields }: { fields: PublicLeadForm['fields'] }) {
  const t = useT();
  return fields.map((field) => {
    const label = t(`leadForm.field.${field.name}`);
    return (
      <Input
        key={field.name}
        name={field.name}
        type={INPUT_TYPES[field.name]}
        autoComplete={AUTOCOMPLETE[field.name]}
        required={field.required}
        maxLength={200}
        label={field.required ? label : `${label} ${t('leadForm.optional')}`}
      />
    );
  });
}

export function LeadFormView({ code, idempotencyKey, utm, form }: Props) {
  const t = useT();
  const sending = useFormAction<SubmitState>(submitLeadForm, { status: 'idle' }, (lost) => ({
    status: 'error',
    code: lost.code,
  }));
  const { state, pending } = sending;
  if (state.status === 'sent')
    return (
      <p role="status" className="rounded-control border border-line bg-surface p-4 text-ink">
        {t('leadForm.thanks')}
      </p>
    );
  return (
    <form
      {...sending.form}
      className="flex flex-col gap-4 rounded-control border border-line bg-surface p-4"
    >
      <h2>{form.title}</h2>
      <input type="hidden" name="code" value={code} />
      <input type="hidden" name="key" value={idempotencyKey} />
      <input type="hidden" name="utm" value={JSON.stringify(utm)} />
      <FieldInputs fields={form.fields} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="consent" className="mt-1" />
        <span dir="auto">{form.consent_text}</span>
      </label>
      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-danger-600">
          {t(errorKey(state.code))}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? t('leadForm.sending') : t('leadForm.submit')}
      </Button>
    </form>
  );
}
