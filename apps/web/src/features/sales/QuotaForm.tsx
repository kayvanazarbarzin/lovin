'use client';
// New quota (T-503): the owner (a team, one of its users, a territory or a customer group), the
// responsible team, a Jalali month or quarter and the target amount in rials. An edited quota
// (T-597) keeps its owner and team and changes only the period and the amount. The choices come
// from the API; it checks the team scope, the owner and overlapping quotas again.
import { Input } from '@lavin/ui';
import { useState } from 'react';
import { createQuota, updateQuota } from '../../app/(app)/admin/settings/quotas/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import {
  monthName,
  OWNER_TYPES,
  ownerLabel,
  quotaDraft,
  quotaPatch,
  typedNumber,
  type OwnerType,
  type PeriodKind,
  type Quota,
  type QuotaDraft as Draft,
  type QuotaInput,
  type QuotaTeam,
} from './quota-model.ts';
import { FormFrame, type Action } from './TerritoryForm.tsx';

type Option = { value: string; label: string };
export interface QuotaChoices {
  teams: QuotaTeam[];
  territories: { id: string; name: string }[];
  groups: { id: string; name: string }[];
}

const toOptions = (items: { id: string; name: string }[]): Option[] =>
  items.map((item) => ({ value: item.id, label: item.name }));

function ownerOptions(draft: Draft, choices: QuotaChoices): Option[] {
  if (draft.ownerType === 'team') return toOptions(choices.teams);
  if (draft.ownerType === 'user')
    return toOptions(choices.teams.find((team) => team.id === draft.teamId)?.members ?? []);
  return toOptions(draft.ownerType === 'territory' ? choices.territories : choices.groups);
}

function inputOf(draft: Draft): QuotaInput {
  const own = draft.ownerType === 'team';
  return {
    owner_type: draft.ownerType,
    owner_id: draft.ownerId,
    ...(own || !draft.teamId ? {} : { team_id: draft.teamId }),
    period: { kind: draft.kind, year: typedNumber(draft.year), number: Number(draft.number) },
    target_amount: typedNumber(draft.amount),
  };
}

function PeriodFields(props: { draft: Draft; change: (next: Partial<Draft>) => void }) {
  const t = useT();
  const locale = useLocale();
  const { draft, change } = props;
  const count = draft.kind === 'month' ? 12 : 4;
  const numbers = Array.from({ length: count }, (_, index) => ({
    value: String(index + 1),
    label:
      draft.kind === 'month'
        ? monthName(index + 1, locale)
        : t('quota.quarter', { number: index + 1 }),
  }));
  const kinds = (['month', 'quarter'] as const).map((kind) => ({
    value: kind,
    label: t(`quota.periodKind.${kind}`),
  }));
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <SelectField
        label={t('quota.periodKind')}
        value={draft.kind}
        options={kinds}
        onChange={(kind) => change({ kind: kind as PeriodKind, number: '1' })}
      />
      <SelectField
        label={t(`quota.periodKind.${draft.kind}`)}
        value={draft.number}
        options={numbers}
        onChange={(number) => change({ number })}
      />
      <Input
        label={t('quota.year')}
        inputMode="numeric"
        value={draft.year}
        onChange={(event) => change({ year: event.target.value })}
      />
    </div>
  );
}

function OwnerFields(props: {
  draft: Draft;
  choices: QuotaChoices;
  change: (next: Partial<Draft>) => void;
}) {
  const t = useT();
  const { draft, change } = props;
  const choose = { value: '', label: t('quota.choose') };
  const types = OWNER_TYPES.map((type) => ({ value: type, label: t(`quota.ownerType.${type}`) }));
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <SelectField
        label={t('quota.ownerType')}
        value={draft.ownerType}
        options={types}
        onChange={(type) => change({ ownerType: type as OwnerType, ownerId: '' })}
      />
      {draft.ownerType === 'team' ? null : (
        <SelectField
          label={t('quota.team')}
          value={draft.teamId}
          options={[choose, ...toOptions(props.choices.teams)]}
          onChange={(teamId) =>
            change({ teamId, ...(draft.ownerType === 'user' ? { ownerId: '' } : {}) })
          }
        />
      )}
      <SelectField
        label={t('quota.owner')}
        value={draft.ownerId}
        options={[choose, ...ownerOptions(draft, props.choices)]}
        onChange={(ownerId) => change({ ownerId })}
      />
    </div>
  );
}

const blankDraft = (year: string): Draft => ({
  ownerType: 'team',
  ownerId: '',
  teamId: '',
  kind: 'month',
  number: '1',
  year,
  amount: '',
});

/** The create or edit call for the form's values, with its success line. */
function quotaSave(draft: Draft, editing: Quota | null) {
  if (!editing) return { call: () => createQuota(inputOf(draft)), done: 'quota.created' } as const;
  const target = { id: editing.id, version: editing.version };
  return { call: () => updateQuota(target, quotaPatch(draft)), done: 'quota.saved' } as const;
}

interface QuotaFormProps {
  choices: QuotaChoices;
  year: number;
  editing: Quota | null;
  action: Action;
  onDone: () => void;
  onCancel: () => void;
}

/**
 * The quota form; the parent keys it by the edited quota, so a switch starts it afresh. A save of
 * an edit hands back to the parent (`onDone`), a new quota leaves the form empty for the next one.
 */
export function QuotaForm(props: QuotaFormProps) {
  const t = useT();
  const { editing, action } = props;
  const [draft, setDraft] = useState(() =>
    editing ? quotaDraft(editing) : blankDraft(String(props.year)),
  );
  const change = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  async function submit() {
    const save = quotaSave(draft, editing);
    if (!(await action.run(save.call, save.done))) return;
    if (editing) props.onDone();
    else setDraft(blankDraft(draft.year));
  }
  return (
    <FormFrame
      title={editing ? t('quota.editing', { name: ownerLabel(editing, t) }) : t('quota.new')}
      submit={editing ? t('common.save') : t('quota.create')}
      busy={action.busy}
      message={action.message}
      onSubmit={() => void submit()}
      onCancel={editing ? props.onCancel : undefined}
    >
      {editing ? null : <OwnerFields draft={draft} choices={props.choices} change={change} />}
      <PeriodFields draft={draft} change={change} />
      <Input
        label={t('quota.target')}
        inputMode="numeric"
        required
        value={draft.amount}
        onChange={(event) => change({ amount: event.target.value })}
      />
    </FormFrame>
  );
}
