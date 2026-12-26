'use client';
// Create or edit a deal (T-541): title, amount, the linked contact / account and (T-504) the
// expected close day and forecast category; a new deal also picks its pipeline and starts on its
// first stage. Editing sends only changed fields with the
// version the page holds; the stage changes only on the board. With product lines (T-554) the
// amount is their net total and only the lines change it.
import { toLatinDigits, type MessageKey } from '@lavin/i18n';
import { Button, Input, JalaliDatePicker } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createDeal, editDeal } from '../../app/(app)/crm/deals/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';
import {
  dayOf,
  dealBody,
  FORECAST_CATEGORIES,
  readAmount,
  type Deal,
  type DealEntry,
  type PipelineItem,
} from './deal-model.ts';
import { Notice, type Message } from './Notice.tsx';
import type { Option } from './RecordForm.tsx';
import { RecordPicker } from './RecordPicker.tsx';

const CODES: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'crm.problem.stale',
  VALIDATION_FAILED: 'crm.problem.invalid',
  UNKNOWN_PIPELINE: 'crm.deal.problem.pipeline',
  UNKNOWN_CONTACT: 'crm.deal.problem.contact',
  UNKNOWN_ACCOUNT: 'crm.deal.problem.account',
};

interface Props {
  deal?: Deal;
  pipelines: PipelineItem[];
  pipelineKey?: string;
  contacts: Option[];
  accounts: Option[];
  /** The deal has product lines (T-554): the amount follows them. */
  amountLocked?: boolean;
}

function useSave(props: Props) {
  const router = useRouter();
  const [base, setBase] = useState(props.deal);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function save(entry: DealEntry, pipelineKey: string, markSaved: () => void) {
    const amount = readAmount(entry.amount, toLatinDigits);
    if (amount === 'invalid') return setMessage({ key: 'crm.deal.problem.amount', error: true });
    const body = dealBody(entry, amount, base);
    if (base && Object.keys(body).length === 0)
      return setMessage({ key: 'crm.saved', error: false });
    setBusy(true);
    const outcome = base
      ? await settled(editDeal({ id: base.id, version: base.version }, body))
      : await settled(createDeal({ ...body, pipeline_key: pipelineKey }));
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    if (!base) return router.push(`/crm/deals/${outcome.value.id}`);
    markSaved();
    setBase(outcome.value);
    setMessage({ key: 'crm.saved', error: false });
    router.refresh();
  }
  return { save, message, busy, editing: Boolean(base) };
}

const entryOf = (deal?: Deal): DealEntry => ({
  title: deal?.title ?? '',
  amount: deal?.amount === null || deal?.amount === undefined ? '' : String(deal.amount),
  contact_id: deal?.contact_id ?? '',
  account_id: deal?.account_id ?? '',
  expected_close: deal?.expected_close ?? '',
  forecast_category: deal?.forecast_category ?? '',
});

type FieldProps = { entry: DealEntry; change: (name: keyof DealEntry, value: string) => void };

function ForecastFields({ entry, change }: FieldProps) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  const categories = FORECAST_CATEGORIES.map((value) => ({
    value,
    label: t(`crm.deal.category.${value}`),
  }));
  return (
    <>
      <JalaliDatePicker
        label={t('crm.deal.expectedClose')}
        value={entry.expected_close}
        onChange={(value) => change('expected_close', value ? dayOf(value) : '')}
        locale={locale}
        weekStart={weekStart}
      />
      <SelectField
        label={t('crm.deal.forecastCategory')}
        value={entry.forecast_category}
        options={[{ value: '', label: t('crm.deal.category.none') }, ...categories]}
        onChange={(value) => change('forecast_category', value)}
      />
    </>
  );
}

/** The deal's own fields; the lead conversion form (T-576) uses them too. */
export function EntryFields(props: Props & FieldProps) {
  const t = useT();
  return (
    <>
      <Input
        label={t('crm.deal.title')}
        value={props.entry.title}
        maxLength={200}
        required
        onChange={(event) => props.change('title', event.target.value)}
      />
      <Input
        label={t('crm.deal.amount')}
        value={props.entry.amount}
        inputMode="decimal"
        dir="ltr"
        maxLength={24}
        readOnly={props.amountLocked}
        {...(props.amountLocked ? { hint: t('dealLines.amountFromLines') } : {})}
        onChange={(event) => props.change('amount', event.target.value)}
      />
      <LinkFields {...props} />
      <ForecastFields entry={props.entry} change={props.change} />
    </>
  );
}

/** The linked contact and account, each searchable past the first records in scope (T-578). */
function LinkFields(props: Props & FieldProps) {
  const t = useT();
  return (
    <>
      <RecordPicker
        kind="contacts"
        label={t('crm.deal.contact')}
        value={props.entry.contact_id}
        options={props.contacts}
        empty={{ value: '', label: t('crm.deal.noContact') }}
        onChange={(value) => props.change('contact_id', value)}
      />
      <RecordPicker
        kind="accounts"
        label={t('crm.field.account_id')}
        value={props.entry.account_id}
        options={props.accounts}
        empty={{ value: '', label: t('crm.noAccount') }}
        onChange={(value) => props.change('account_id', value)}
      />
    </>
  );
}

export function DealForm(props: Props) {
  const t = useT();
  const [entry, setEntry] = useState(() => entryOf(props.deal));
  const [pipelineKey, setPipelineKey] = useState(
    props.pipelineKey ?? props.pipelines[0]?.key ?? '',
  );
  const markSaved = useUnsavedValue(entry);
  const { save, message, busy, editing } = useSave(props);
  const change = (name: keyof DealEntry, value: string) =>
    setEntry((current) => ({ ...current, [name]: value }));
  const title = editing ? t('crm.edit') : t('crm.deals.create');
  return (
    <form
      aria-label={title}
      className="flex max-w-xl flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save(entry, pipelineKey, markSaved);
      }}
    >
      <h2>{title}</h2>
      {editing ? null : (
        <SelectField
          label={t('crm.deal.pipeline')}
          value={pipelineKey}
          options={props.pipelines.map((item) => ({ value: item.key, label: item.name }))}
          onChange={setPipelineKey}
        />
      )}
      <EntryFields {...props} entry={entry} change={change} />
      <Notice message={message} />
      <div>
        <Button type="submit" disabled={busy}>
          {editing ? t('crm.save') : t('crm.create')}
        </Button>
      </div>
    </form>
  );
}
