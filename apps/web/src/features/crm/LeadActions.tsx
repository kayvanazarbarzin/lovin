'use client';
// What can be done on a lead's page (T-540): change its status, override the score with a reason
// (audited by the API) and, with `crm.lead.assign`, hand it to someone in the caller's teams who
// may read it (T-584; the API refuses anyone else with UNKNOWN_ASSIGNEE). Each change carries the
// version the page holds; someone else's save in between is a conflict message.
// The customer's account (T-538) can be set or changed here; the API cannot clear it.
// The name (T-593) can be changed too, unless the field policy masks it for the caller.
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { changeLead } from '../../app/(app)/crm/leads/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import {
  LEAD_PROBLEMS,
  LEAD_STATUSES,
  maskedName,
  OVERRIDE_REASONS,
  readOverride,
  validName,
  type Lead,
  type LeadChange,
  type OverrideReason,
  type Person,
} from './lead-model.ts';
import { Notice, type Message } from './Notice.tsx';
import type { Option } from './RecordForm.tsx';
import { RecordPicker } from './RecordPicker.tsx';

function useChange(lead: Lead) {
  const router = useRouter();
  const [version, setVersion] = useState(lead.version);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function apply(change: LeadChange) {
    setBusy(true);
    const outcome = await settled(changeLead({ id: lead.id, version }, change));
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(LEAD_PROBLEMS, outcome), error: true });
    setVersion(outcome.value.version);
    setMessage({ key: 'crm.saved', error: false });
    router.refresh();
  }
  return { apply, message, setMessage, busy };
}

function Part(props: { title: string; onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      aria-label={props.title}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {props.children}
    </form>
  );
}

function NamePart(props: { lead: Lead; apply: (change: LeadChange) => void; busy: boolean }) {
  const t = useT();
  const saved = props.lead.full_name ?? '';
  const [fullName, setFullName] = useState(saved);
  const changed = fullName.trim() !== saved;
  return (
    <Part title={t('crm.lead.name.title')} onSubmit={() => props.apply({ kind: 'name', fullName })}>
      <Input
        label={t('crm.field.full_name')}
        value={fullName}
        maxLength={200}
        onChange={(event) => setFullName(event.target.value)}
      />
      <Button type="submit" disabled={props.busy || !changed || !validName(fullName)}>
        {t('crm.lead.name.save')}
      </Button>
    </Part>
  );
}

function StatusPart(props: { lead: Lead; apply: (change: LeadChange) => void; busy: boolean }) {
  const t = useT();
  const [status, setStatus] = useState(props.lead.status);
  return (
    <Part
      title={t('crm.lead.statusTitle')}
      onSubmit={() => props.apply({ kind: 'status', status })}
    >
      <SelectField
        label={t('crm.field.status')}
        value={status}
        options={LEAD_STATUSES.map((item) => ({ value: item, label: t(`crm.leadStatus.${item}`) }))}
        onChange={(value) => setStatus(value as Lead['status'])}
      />
      <Button type="submit" disabled={props.busy || status === props.lead.status}>
        {t('crm.lead.saveStatus')}
      </Button>
    </Part>
  );
}

function OverridePart(props: {
  lead: Lead;
  apply: (change: LeadChange) => void;
  invalid: () => void;
  busy: boolean;
}) {
  const t = useT();
  const [text, setText] = useState(props.lead.score_override?.toString() ?? '');
  const [reason, setReason] = useState<OverrideReason>('sales_review');
  const submit = () => {
    const score = readOverride(text);
    if (score === 'invalid') return props.invalid();
    props.apply({ kind: 'override', score, reason });
  };
  return (
    <Part title={t('crm.lead.override.title')} onSubmit={submit}>
      <Input
        label={t('crm.lead.override.value')}
        value={text}
        inputMode="numeric"
        dir="ltr"
        maxLength={3}
        onChange={(event) => setText(event.target.value)}
      />
      <SelectField
        label={t('crm.lead.override.reason')}
        value={reason}
        options={OVERRIDE_REASONS.map((item) => ({
          value: item,
          label: t(`crm.overrideReason.${item}`),
        }))}
        onChange={(value) => setReason(value as OverrideReason)}
      />
      <Button type="submit" disabled={props.busy}>
        {t('crm.lead.override.save')}
      </Button>
    </Part>
  );
}

function AssignPart(props: {
  lead: Lead;
  people: Person[];
  apply: (change: LeadChange) => void;
  busy: boolean;
}) {
  const t = useT();
  const [ownerId, setOwnerId] = useState(props.lead.owner_id ?? '');
  const options = props.people.map((person) => ({ value: person.id, label: person.name }));
  if (!options.some((option) => option.value === ownerId))
    options.unshift({ value: ownerId, label: t('crm.choose') });
  return (
    <Part
      title={t('crm.lead.assign.title')}
      onSubmit={() => props.apply({ kind: 'owner', ownerId })}
    >
      <SelectField
        label={t('crm.lead.assign.to')}
        value={ownerId}
        options={options}
        onChange={setOwnerId}
      />
      <Button type="submit" disabled={props.busy || !ownerId || ownerId === props.lead.owner_id}>
        {t('crm.lead.assign.save')}
      </Button>
    </Part>
  );
}

function AccountPart(props: {
  lead: Lead;
  accounts: Option[];
  apply: (change: LeadChange) => void;
  busy: boolean;
}) {
  const t = useT();
  const [accountId, setAccountId] = useState(props.lead.account_id ?? '');
  return (
    <Part
      title={t('crm.lead.account.title')}
      onSubmit={() => props.apply({ kind: 'account', accountId })}
    >
      <RecordPicker
        kind="accounts"
        label={t('crm.field.account_id')}
        value={accountId}
        options={props.accounts}
        empty={accountId ? undefined : { value: '', label: t('crm.choose') }}
        onChange={setAccountId}
      />
      <Button
        type="submit"
        disabled={props.busy || !accountId || accountId === props.lead.account_id}
      >
        {t('crm.lead.account.save')}
      </Button>
    </Part>
  );
}

type ActionsProps = { lead: Lead; people: Person[] | null; accounts: Option[] | null };

export function LeadActions(props: ActionsProps) {
  const t = useT();
  const { apply, message, setMessage, busy } = useChange(props.lead);
  const run = (change: LeadChange) => void apply(change);
  return (
    <section
      aria-labelledby="lead-actions"
      className="flex max-w-xl flex-col gap-4 rounded-control border border-line bg-surface p-4"
    >
      <h2 id="lead-actions">{t('crm.lead.actions')}</h2>
      {maskedName(props.lead) ? null : (
        // Keyed by the saved name: after a save the form starts again from the API's normalized name.
        <NamePart key={props.lead.full_name ?? ''} lead={props.lead} apply={run} busy={busy} />
      )}
      <StatusPart lead={props.lead} apply={run} busy={busy} />
      <OverridePart
        lead={props.lead}
        apply={run}
        invalid={() => setMessage({ key: 'crm.problem.score', error: true })}
        busy={busy}
      />
      {props.people ? (
        <AssignPart lead={props.lead} people={props.people} apply={run} busy={busy} />
      ) : null}
      {props.accounts ? (
        <AccountPart lead={props.lead} accounts={props.accounts} apply={run} busy={busy} />
      ) : null}
      <Notice message={message} />
    </section>
  );
}
