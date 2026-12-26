'use client';
// Manual lead entry (T-540, SALE-001). The API normalises Persian letters and digits and the phone;
// the new lead's page then shows any duplicate candidates. Nothing is merged on its own. A lead may
// name the customer's account (T-538); group assignment rules then place it by the account's groups.
import type { MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createLead } from '../../app/(app)/crm/leads/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { leadInput, MANUAL_SOURCES, type LeadEntry } from './lead-model.ts';
import { Notice, type Message } from './Notice.tsx';
import type { Option } from './RecordForm.tsx';
import { RecordPicker } from './RecordPicker.tsx';

const CODES: Readonly<Record<string, MessageKey>> = {
  VALIDATION_FAILED: 'crm.problem.invalid',
  UNKNOWN_ACCOUNT: 'crm.deal.problem.account',
};
const EMPTY: LeadEntry = {
  full_name: '',
  company_name: '',
  phone: '',
  email: '',
  source: 'manual',
  account_id: '',
};

function useEntry() {
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function submit(entry: LeadEntry) {
    const input = leadInput(entry);
    if (!input) return setMessage({ key: 'crm.problem.leadContact', error: true });
    setBusy(true);
    const outcome = await settled(createLead(input));
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    router.push(`/crm/leads/${outcome.value.id}`);
  }
  return { submit, message, busy };
}

type SetEntry = (change: (current: LeadEntry) => LeadEntry) => void;

function AccountField({ entry, setEntry, accounts }: FieldsProps) {
  const t = useT();
  if (!accounts.length) return null;
  return (
    <RecordPicker
      kind="accounts"
      label={t('crm.field.account_id')}
      value={entry.account_id}
      options={accounts}
      empty={{ value: '', label: t('crm.noAccount') }}
      onChange={(value) => setEntry((current) => ({ ...current, account_id: value }))}
    />
  );
}

type FieldsProps = { entry: LeadEntry; setEntry: SetEntry; accounts: Option[] };

function EntryFields({ entry, setEntry, accounts }: FieldsProps) {
  const t = useT();
  const field = (name: Exclude<keyof LeadEntry, 'source' | 'account_id'>) => ({
    label: t(`crm.field.${name}`),
    value: entry[name],
    maxLength: 200,
    onChange: (event: { target: { value: string } }) =>
      setEntry((current) => ({ ...current, [name]: event.target.value })),
  });
  return (
    <>
      <Input {...field('full_name')} />
      <Input {...field('company_name')} />
      <Input {...field('phone')} type="tel" dir="ltr" inputMode="tel" maxLength={32} />
      <Input {...field('email')} type="email" dir="ltr" />
      <SelectField
        label={t('crm.field.source')}
        value={entry.source}
        options={MANUAL_SOURCES.map((source) => ({
          value: source,
          label: t(`crm.leadSource.${source}`),
        }))}
        onChange={(value) =>
          setEntry((current) => ({ ...current, source: value as LeadEntry['source'] }))
        }
      />
      <AccountField entry={entry} setEntry={setEntry} accounts={accounts} />
    </>
  );
}

/** `accounts`: those the caller may see (empty without the grant: no account field). */
export function LeadEntryForm({ accounts }: { accounts: Option[] }) {
  const t = useT();
  const [entry, setEntry] = useState(EMPTY);
  const { submit, message, busy } = useEntry();
  return (
    <form
      aria-label={t('crm.leads.create')}
      className="flex max-w-xl flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(entry);
      }}
    >
      <h2>{t('crm.leads.create')}</h2>
      <EntryFields entry={entry} setEntry={setEntry} accounts={accounts} />
      <Notice message={message} />
      <div>
        <Button type="submit" disabled={busy}>
          {t('crm.create')}
        </Button>
      </div>
    </form>
  );
}
