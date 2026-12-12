'use client';
// New quota (T-503): the owner (a team, one of its users, a territory or a customer group), the
// responsible team, a Jalali month or quarter and the target amount in rials. The choices come
// from the API; it checks the team scope, the owner and overlapping quotas again.
import { Input } from '@lavin/ui';
import { useState } from 'react';
import { createQuota } from '../../app/(app)/admin/settings/quotas/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import {
  monthName,
  OWNER_TYPES,
  typedNumber,
  type OwnerType,
  type PeriodKind,
  type QuotaInput,
  type QuotaTeam,
} from './quota-model.ts';
import { FormFrame, useAction } from './TerritoryForm.tsx';

type Option = { value: string; label: string };
export interface QuotaChoices {
  teams: QuotaTeam[];
  territories: { id: string; name: string }[];
  groups: { id: string; name: string }[];
}

interface Draft {
  ownerType: OwnerType;
  ownerId: string;
  teamId: string;
  kind: PeriodKind;
  number: string;
  year: string;
  amount: string;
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

export function QuotaForm(props: { choices: QuotaChoices; year: number }) {
  const t = useT();
  const blank: Draft = {
    ownerType: 'team',
    ownerId: '',
    teamId: '',
    kind: 'month',
    number: '1',
    year: String(props.year),
    amount: '',
  };
  const [draft, setDraft] = useState<Draft>(blank);
  const { message, busy, run } = useAction();
  const change = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  async function submit() {
    if (await run(() => createQuota(inputOf(draft)), 'quota.created'))
      setDraft({ ...blank, year: draft.year });
  }
  return (
    <FormFrame
      title={t('quota.new')}
      submit={t('quota.create')}
      busy={busy}
      message={message}
      onSubmit={() => void submit()}
    >
      <OwnerFields draft={draft} choices={props.choices} change={change} />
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
