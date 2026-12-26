'use client';
// The lead conversion form (T-576): the new-deal fields started from the lead, and a contact
// choice whose entry «مخاطب جدید از سرنخ» (picked by default when allowed) makes a contact from
// the lead. Full success opens the new deal. If the lead could not be marked converted (or someone
// converted it meanwhile, which makes this deal a duplicate), the form gives way to a focused
// notice that links the deal, so nobody converts it again by retrying.
import { toLatinDigits } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { convertLead } from '../../app/(app)/crm/leads/[id]/convert/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { dealBody, readAmount, type DealEntry, type PipelineItem } from './deal-model.ts';
import { EntryFields } from './DealForm.tsx';
import {
  CONVERT_PROBLEMS,
  convertEntry,
  contactName,
  NEW_CONTACT,
  type LeadMark,
} from './lead-convert-model.ts';
import type { Lead } from './lead-model.ts';
import { Notice, type Message } from './Notice.tsx';
import type { Option } from './RecordForm.tsx';

interface Props {
  lead: Lead;
  pipelines: PipelineItem[];
  contacts: Option[];
  accounts: Option[];
  /** The caller may create contacts and the lead has a name for one. */
  canNewContact: boolean;
}

function useConvert(props: Props) {
  const t = useT();
  const router = useRouter();
  const [contacts, setContacts] = useState(props.contacts);
  const [message, setMessage] = useState<Message>(null);
  const [made, setMade] = useState<{ dealId: string; lead: LeadMark } | null>(null);
  const [busy, setBusy] = useState(false);
  async function convert(entry: DealEntry, pipelineKey: string, pick: (id: string) => void) {
    const amount = readAmount(entry.amount, toLatinDigits);
    if (amount === 'invalid') return setMessage({ key: 'crm.deal.problem.amount', error: true });
    const newContact = entry.contact_id === NEW_CONTACT;
    const { contact_id: picked, ...rest } = dealBody(entry, amount);
    const contact = newContact || picked === undefined ? {} : { contact_id: picked };
    setBusy(true);
    const deal = { ...rest, ...contact, pipeline_key: pipelineKey };
    const result = await settled(convertLead({ leadId: props.lead.id, deal, newContact }));
    setBusy(false);
    if (result.ok && result.lead === 'marked') return router.push(`/crm/deals/${result.dealId}`);
    if (result.ok) return setMade({ dealId: result.dealId, lead: result.lead });
    const kept = 'contactId' in result ? result.contactId : undefined;
    if (kept) {
      setContacts((current) => [{ value: kept, label: contactName(props.lead) }, ...current]);
      pick(kept);
    }
    setMessage({ key: problemKey(CONVERT_PROBLEMS, result), error: true });
  }
  const name = contactName(props.lead);
  const fresh = props.canNewContact
    ? [{ value: NEW_CONTACT, label: t('crm.lead.convert.newContact', { name }) }]
    : [];
  return { convert, contacts: [...fresh, ...contacts], message, made, busy };
}

/** Replaces the form, so focus moves here and screen readers read it. */
function Made({ dealId, lead }: { dealId: string; lead: LeadMark }) {
  const t = useT();
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => notice.current?.focus(), []);
  return (
    <div
      ref={notice}
      role="status"
      tabIndex={-1}
      className="flex max-w-xl flex-col gap-2 rounded-control border border-line bg-surface p-4"
    >
      <p>
        {lead === 'converted_elsewhere'
          ? t('crm.lead.convert.duplicate')
          : t('crm.lead.convert.unmarked')}
      </p>
      <a href={`/crm/deals/${dealId}`} className="text-brand-700 underline">
        {t('crm.lead.convert.openDeal')}
      </a>
    </div>
  );
}

export function LeadConvertForm(props: Props) {
  const t = useT();
  const [entry, setEntry] = useState(() => convertEntry(props.lead, props.canNewContact));
  const [pipelineKey, setPipelineKey] = useState(props.pipelines[0]?.key ?? '');
  const { convert, contacts, message, made, busy } = useConvert(props);
  const change = (name: keyof DealEntry, value: string) =>
    setEntry((current) => ({ ...current, [name]: value }));
  if (made) return <Made {...made} />;
  return (
    <form
      aria-label={t('crm.lead.convert.title')}
      className="flex max-w-xl flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void convert(entry, pipelineKey, (id) => change('contact_id', id));
      }}
    >
      <SelectField
        label={t('crm.deal.pipeline')}
        value={pipelineKey}
        options={props.pipelines.map((item) => ({ value: item.key, label: item.name }))}
        onChange={setPipelineKey}
      />
      <EntryFields
        pipelines={props.pipelines}
        contacts={contacts}
        accounts={props.accounts}
        entry={entry}
        change={change}
      />
      <Notice message={message} />
      <div>
        <Button type="submit" disabled={busy}>
          {t('crm.lead.convert.submit')}
        </Button>
      </div>
    </form>
  );
}
