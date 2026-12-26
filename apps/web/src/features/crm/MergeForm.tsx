'use client';
// Merging a duplicate into the lead that stays (T-540, SALE-002): for each field where both have
// different values, the person picks which one the kept lead takes. The duplicate is removed and
// its tasks move over; the merge can be rolled back from the kept lead's page.
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mergeLead } from '../../app/(app)/crm/leads/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { differing, leadName, type Lead, type MergeField } from './lead-model.ts';
import { Notice, type Message } from './Notice.tsx';

const CODES: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'crm.problem.stale',
  MERGE_INVALID: 'crm.problem.mergeInvalid',
};

function Choice(props: {
  field: MergeField;
  kept: Lead;
  duplicate: Lead;
  fromDuplicate: boolean;
  choose: (fromDuplicate: boolean) => void;
}) {
  const t = useT();
  const { field } = props;
  const option = (fromDuplicate: boolean) => (
    <label className="flex items-center gap-2">
      <input
        type="radio"
        name={field}
        checked={props.fromDuplicate === fromDuplicate}
        onChange={() => props.choose(fromDuplicate)}
      />
      <bdi>{(fromDuplicate ? props.duplicate[field] : props.kept[field]) ?? '—'}</bdi>
    </label>
  );
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-medium">{t(`crm.field.${field}`)}</legend>
      {option(false)}
      {option(true)}
    </fieldset>
  );
}

function useMerge(kept: Lead, duplicate: Lead) {
  const router = useRouter();
  const [taken, setTaken] = useState<MergeField[]>(() =>
    differing(kept, duplicate).filter((field) => !kept[field]),
  );
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    const outcome = await settled(mergeLead({ keptId: kept.id, duplicateId: duplicate.id, taken }));
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    router.push(`/crm/leads/${kept.id}`);
  }
  const choose = (field: MergeField) => (fromDuplicate: boolean) =>
    setTaken((current) =>
      fromDuplicate ? [...current, field] : current.filter((item) => item !== field),
    );
  return { taken, choose, submit, message, busy };
}

export function MergeForm({ kept, duplicate }: { kept: Lead; duplicate: Lead }) {
  const t = useT();
  const { taken, choose, submit, message, busy } = useMerge(kept, duplicate);
  return (
    <form
      aria-label={t('crm.merge.title')}
      className="flex max-w-xl flex-col gap-4 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-sm">
        {t('crm.merge.intro', { kept: leadName(kept), duplicate: leadName(duplicate) })}
      </p>
      {differing(kept, duplicate).map((field) => (
        <Choice
          key={field}
          field={field}
          kept={kept}
          duplicate={duplicate}
          fromDuplicate={taken.includes(field)}
          choose={choose(field)}
        />
      ))}
      <Notice message={message} />
      <div className="flex items-center gap-4">
        <Button type="submit" disabled={busy}>
          {t('crm.merge.submit')}
        </Button>
        <a href={`/crm/leads/${kept.id}`} className="text-sm text-brand-700 underline">
          {t('crm.merge.cancel')}
        </a>
      </div>
    </form>
  );
}
