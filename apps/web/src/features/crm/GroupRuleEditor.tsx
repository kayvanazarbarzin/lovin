'use client';
// The condition sets of a customer group (T-537): each set is a fieldset of conditions that must
// all hold; an account matches when one set holds. A condition picks an attribute, "one of" or
// "none of", and its values — from the tenant's list where there is one, typed otherwise.
import type { MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useId, useState } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import {
  GROUP_ATTRIBUTES,
  isListed,
  newCondition,
  newSet,
  readValues,
  type Condition,
  type GroupAttribute,
  type GroupRule,
  type ListedAttribute,
} from './group-model.ts';

export type Lists = Record<ListedAttribute, { value: string; label: string }[]>;

const LABEL: Record<GroupAttribute, MessageKey> = {
  customer_type: 'crm.field.customer_type',
  tier: 'crm.field.tier',
  industry: 'crm.field.industry',
  province: 'crm.field.province',
  country: 'crm.field.country',
  city: 'crm.field.city',
  postal_code: 'crm.group.attribute.postal_code',
  team: 'crm.group.attribute.team',
};

function ListedValues(props: {
  condition: Condition;
  options: { value: string; label: string }[];
  onChange: (values: string[]) => void;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {t('crm.group.values')}
      </label>
      <select
        id={id}
        multiple
        size={5}
        value={props.condition.values}
        onChange={(event) =>
          props.onChange([...event.target.selectedOptions].map((option) => option.value))
        }
        className="rounded-control border border-line bg-surface p-1 text-sm text-ink"
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

const sameValues = (a: string[], b: string[]) => a.join('\u0000') === b.join('\u0000');

/** Typed values keep the user's text while it reads as the condition's values; rows are keyed by
 * position, so after a row above is removed the text follows the values that moved in. */
function TypedValues(props: { condition: Condition; onChange: (values: string[]) => void }) {
  const t = useT();
  const { values } = props.condition;
  const [text, setText] = useState(values.join('، '));
  const shown = sameValues(readValues(text), values) ? text : values.join('، ');
  return (
    <Input
      label={t('crm.group.valuesTyped')}
      value={shown}
      maxLength={2000}
      onChange={(event) => {
        setText(event.target.value);
        props.onChange(readValues(event.target.value));
      }}
    />
  );
}

function ValuesField(props: {
  condition: Condition;
  lists: Lists;
  onChange: (values: string[]) => void;
}) {
  const { attribute } = props.condition;
  if (isListed(attribute)) {
    return (
      <ListedValues
        condition={props.condition}
        options={props.lists[attribute]}
        onChange={props.onChange}
      />
    );
  }
  return <TypedValues key={attribute} condition={props.condition} onChange={props.onChange} />;
}

function ConditionRow(props: {
  condition: Condition;
  lists: Lists;
  onChange: (condition: Condition) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { condition, onChange } = props;
  return (
    <div className="flex flex-wrap items-end gap-3 border-b border-line pb-3">
      <SelectField
        label={t('crm.group.attribute')}
        value={condition.attribute}
        options={GROUP_ATTRIBUTES.map((item) => ({ value: item, label: t(LABEL[item]) }))}
        onChange={(value) =>
          onChange({ ...condition, attribute: value as GroupAttribute, values: [] })
        }
      />
      <SelectField
        label={t('crm.group.op')}
        value={condition.op}
        options={[
          { value: 'in', label: t('crm.group.op.in') },
          { value: 'not_in', label: t('crm.group.op.not_in') },
        ]}
        onChange={(value) => onChange({ ...condition, op: value === 'not_in' ? 'not_in' : 'in' })}
      />
      <ValuesField
        condition={condition}
        lists={props.lists}
        onChange={(values) => onChange({ ...condition, values })}
      />
      <Button type="button" variant="secondary" onClick={props.onRemove}>
        {t('crm.group.removeCondition')}
      </Button>
    </div>
  );
}

function SetFieldset(props: {
  all: Condition[];
  index: number;
  lists: Lists;
  onChange: (all: Condition[]) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { all, onChange } = props;
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line bg-surface p-3">
      <legend className="px-1 text-sm font-semibold">
        {t('crm.group.set', { n: props.index + 1 })}
      </legend>
      {all.map((condition, at) => (
        <ConditionRow
          key={at}
          condition={condition}
          lists={props.lists}
          onChange={(next) => onChange(all.map((item, i) => (i === at ? next : item)))}
          onRemove={() => onChange(all.filter((_, i) => i !== at))}
        />
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          onClick={() => onChange([...all, newCondition()])}
        >
          {t('crm.group.addCondition')}
        </Button>
        <Button type="button" variant="secondary" onClick={props.onRemove}>
          {t('crm.group.removeSet')}
        </Button>
      </div>
    </fieldset>
  );
}

export function GroupRuleEditor(props: {
  rule: GroupRule;
  lists: Lists;
  onChange: (rule: GroupRule) => void;
}) {
  const t = useT();
  const { rule, onChange } = props;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t('crm.group.ruleHint')}</p>
      {rule.any.map((set, index) => (
        <SetFieldset
          key={index}
          all={set.all}
          index={index}
          lists={props.lists}
          onChange={(all) =>
            onChange({ any: rule.any.map((item, at) => (at === index ? { all } : item)) })
          }
          onRemove={() => onChange({ any: rule.any.filter((_, at) => at !== index) })}
        />
      ))}
      <div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => onChange({ any: [...rule.any, newSet()] })}
        >
          {t('crm.group.addSet')}
        </Button>
      </div>
    </div>
  );
}
