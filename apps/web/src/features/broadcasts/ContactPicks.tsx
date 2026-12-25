'use client';
// Contacts picked by hand for a broadcast (T-614): pick one, add it, take one off again.
import { formatNumber } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import type { Option } from '../crm/picker-model.ts';
import { RecordPicker } from '../crm/RecordPicker.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { MAX_PICKED } from './broadcast-model.ts';

const NONE: Option = { value: '', label: '—' };

function PickedList({ picked, remove }: { picked: Option[]; remove: (one: Option) => void }) {
  const t = useT();
  if (picked.length === 0) return null;
  return (
    <ul aria-label={t('broadcast.contact.picked')} className="flex flex-wrap gap-2">
      {picked.map((one) => (
        <li
          key={one.value}
          className="flex items-center gap-2 rounded-control border border-line bg-subtle ps-3 text-sm"
        >
          <bdi>{one.label}</bdi>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('broadcast.contact.remove', { name: one.label })}
            onClick={() => remove(one)}
          >
            ×
          </Button>
        </li>
      ))}
    </ul>
  );
}

function AddContact(props: { options: Option[]; full: boolean; add: (one: Option) => void }) {
  const t = useT();
  const [choice, setChoice] = useState(NONE);
  const add = () => {
    if (!choice.value) return;
    props.add(choice);
    setChoice(NONE);
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <RecordPicker
        kind="contacts"
        label={t('broadcast.contact')}
        value={choice.value}
        options={props.options}
        empty={{ value: '', label: t('broadcast.contact.none') }}
        onChange={(value, label) => setChoice({ value, label })}
      />
      <Button type="button" variant="secondary" disabled={props.full} onClick={add}>
        {t('broadcast.contact.add')}
      </Button>
    </div>
  );
}

export function ContactPicks(props: {
  options: Option[];
  picked: Option[];
  onChange: (picked: Option[]) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { picked, onChange } = props;
  const add = (one: Option) => {
    if (!picked.some((other) => other.value === one.value)) onChange([...picked, one]);
  };
  return (
    <div className="flex flex-col gap-3">
      <AddContact options={props.options} full={picked.length >= MAX_PICKED} add={add} />
      <p aria-live="polite" className="text-sm text-muted">
        {t('broadcast.contact.count', {
          count: formatNumber(picked.length, locale),
          max: formatNumber(MAX_PICKED, locale),
        })}
      </p>
      <PickedList
        picked={picked}
        remove={(one) => onChange(picked.filter((other) => other !== one))}
      />
    </div>
  );
}
