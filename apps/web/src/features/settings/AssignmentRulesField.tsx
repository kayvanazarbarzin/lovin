'use client';
// Editor of `crm.assignment_rules` (T-538): group → team and optional owner, picked from the
// tenant's groups, teams and team members; the first rule whose group holds the account applies.
// The text it writes is the setting's JSON, so save, test and the second approval stay the same.
import { Button } from '@lavin/ui';
import { useId } from 'react';
import { GroupSelect } from '../crm/GroupSelect.tsx';
import type { AssignmentChoices } from './value.ts';
import { useT } from '../shell/LocaleProvider.tsx';

type Rule = { group: string; team_id: string; owner_user_id?: string };

const isRule = (value: unknown): value is Rule =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Rule).group === 'string' &&
  typeof (value as Rule).team_id === 'string';

/** The rules in the editor text, or null when the text is not a rules object. */
export function rulesOf(draft: string): Rule[] | null {
  try {
    const value = JSON.parse(draft || 'null') as { rules?: unknown } | null;
    if (value === null) return [];
    const rules = value.rules;
    return Array.isArray(rules) && rules.every(isRule) ? rules : null;
  } catch {
    return null;
  }
}

interface PickerProps {
  label: string;
  empty: string;
  value: string;
  options: { id: string; name: string }[];
  onChange: (value: string) => void;
}

function Picker({ label, empty, value, options, onChange }: PickerProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <select
        id={id}
        className="rounded-control border border-line bg-surface p-2"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{empty}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </div>
  );
}

interface RowProps {
  rule: Rule;
  number: number;
  choices: AssignmentChoices;
  update: (rule: Rule) => void;
  remove: () => void;
}

function RuleRow({ rule, number, choices, update, remove }: RowProps) {
  const t = useT();
  const members = choices.teams.find((team) => team.id === rule.team_id)?.members ?? [];
  const { owner_user_id: owner, ...placement } = rule;
  return (
    <fieldset className="flex flex-wrap items-end gap-3 rounded-control border border-line bg-surface p-3">
      <legend className="px-1 text-sm">{t('settings.assignment.rule', { number })}</legend>
      <GroupSelect
        label={t('settings.assignment.group')}
        empty={t('settings.assignment.chooseGroup')}
        value={rule.group}
        groups={choices.groups}
        onChange={(group) => update({ ...rule, group })}
      />
      <Picker
        label={t('settings.assignment.team')}
        empty={t('settings.assignment.chooseTeam')}
        value={rule.team_id}
        options={choices.teams}
        onChange={(teamId) => update({ group: rule.group, team_id: teamId })}
      />
      <Picker
        label={t('settings.assignment.owner')}
        empty={t('settings.assignment.noOwner')}
        value={owner ?? ''}
        options={members}
        onChange={(userId) => update(userId ? { ...placement, owner_user_id: userId } : placement)}
      />
      <Button variant="ghost" onClick={remove}>
        {t('settings.assignment.remove')}
      </Button>
    </fieldset>
  );
}

interface Props {
  rules: Rule[];
  choices: AssignmentChoices;
  onChange: (draft: string) => void;
  disabled: boolean;
}

export function AssignmentRulesField({ rules, choices, onChange, disabled }: Props) {
  const t = useT();
  const set = (next: Rule[]) => onChange(JSON.stringify({ rules: next }, null, 2));
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-3">
      <legend className="text-sm font-medium text-ink">{t('settings.field.value')}</legend>
      <p className="text-sm text-muted">{t('settings.assignment.hint')}</p>
      {rules.map((rule, index) => (
        <RuleRow
          key={index}
          rule={rule}
          number={index + 1}
          choices={choices}
          update={(next) => set(rules.map((old, at) => (at === index ? next : old)))}
          remove={() => set(rules.filter((_, at) => at !== index))}
        />
      ))}
      <div>
        <Button
          variant="secondary"
          disabled={rules.length >= 50}
          onClick={() => set([...rules, { group: '', team_id: '' }])}
        >
          {t('settings.assignment.add')}
        </Button>
      </div>
    </fieldset>
  );
}
