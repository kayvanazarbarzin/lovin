'use client';
// Create or edit an account or contact (T-539). Editing sends only changed fields with the version
// the page was opened at; someone else's save in between comes back as a conflict message.
import type { MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createRecord, updateRecord } from '../../app/(app)/crm/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import {
  initialForm,
  TEXT_MAX,
  toInput,
  type CrmKind,
  type CrmRecord,
  type FieldName,
  type RecordForm as Form,
} from './model.ts';

const CODES: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'crm.problem.stale',
  VALIDATION_FAILED: 'crm.problem.invalid',
};

export interface Option {
  value: string;
  label: string;
}

interface Props {
  kind: CrmKind;
  record?: CrmRecord;
  /** Accounts a contact can belong to (contacts only). */
  accounts?: Option[];
  accountId?: string;
}

type Message = { key: MessageKey; error: boolean } | null;

function useSubmit(props: Props) {
  const router = useRouter();
  const [base, setBase] = useState(props.record);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function submit(form: Form) {
    const parsed = toInput(props.kind, form, base);
    if (!parsed.ok) return setMessage({ key: parsed.problem, error: true });
    setBusy(true);
    const outcome = base
      ? await updateRecord(props.kind, { id: base.id, version: base.version }, parsed.input)
      : await createRecord(props.kind, parsed.input);
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    if (!base) return router.push(`/crm/${props.kind}/${outcome.value.id}`);
    setBase(outcome.value);
    setMessage({ key: 'crm.saved', error: false });
    router.refresh();
  }
  return { submit, message, busy, editing: Boolean(base) };
}

function FormMessage({ message }: { message: Message }) {
  const t = useT();
  if (!message) return null;
  return (
    <p
      role={message.error ? 'alert' : 'status'}
      className={message.error ? 'text-sm text-danger-600' : 'text-sm text-success-600'}
    >
      {t(message.key)}
    </p>
  );
}

type Change = (name: FieldName, value: string) => void;

function KindFields(props: { kind: CrmKind; form: Form; accounts: Option[]; change: Change }) {
  const t = useT();
  const field = (name: FieldName) => ({
    label: t(`crm.field.${name}`),
    value: props.form[name] ?? '',
    maxLength: TEXT_MAX,
    onChange: (event: { target: { value: string } }) => props.change(name, event.target.value),
  });
  if (props.kind === 'accounts') return <Input {...field('industry')} />;
  return (
    <>
      <Input {...field('phone')} type="tel" dir="ltr" inputMode="tel" />
      <Input {...field('email')} type="email" dir="ltr" />
      <SelectField
        label={t('crm.field.account_id')}
        value={props.form.account_id ?? ''}
        options={[{ value: '', label: t('crm.noAccount') }, ...props.accounts]}
        onChange={(value) => props.change('account_id', value)}
      />
    </>
  );
}

export function RecordForm(props: Props) {
  const t = useT();
  const [form, setForm] = useState(() => initialForm(props.kind, props.record, props.accountId));
  const { submit, message, busy, editing } = useSubmit(props);
  const title = editing ? t('crm.edit') : t(`crm.${props.kind}.create`);
  const change: Change = (name, value) => setForm((current) => ({ ...current, [name]: value }));
  return (
    <form
      aria-label={title}
      className="flex max-w-xl flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(form);
      }}
    >
      <h2 className="font-semibold">{title}</h2>
      <Input
        label={t('crm.field.name')}
        value={form.name ?? ''}
        maxLength={TEXT_MAX}
        required
        onChange={(event) => change('name', event.target.value)}
      />
      <KindFields kind={props.kind} form={form} accounts={props.accounts ?? []} change={change} />
      <FormMessage message={message} />
      <div>
        <Button type="submit" disabled={busy}>
          {editing ? t('crm.save') : t('crm.create')}
        </Button>
      </div>
    </form>
  );
}
