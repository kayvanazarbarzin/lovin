'use client';
// T-578: a contact or account picker that reaches past the first records in scope. A search box
// above the native select asks the BFF (`searchRecords`, the API's `q`) after a short pause and
// shows the matches in the select, keeping the "none" choice and the current pick; an empty search
// brings the starting choices back. Enter in the box does not submit the surrounding form.
import { Input } from '@lavin/ui';
import { useEffect, useState } from 'react';
import { searchRecords } from '../../app/(app)/crm/actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { CrmKind } from './model.ts';
import { optionOf, pickerOptions, type Option } from './picker-model.ts';

const PAUSE_MS = 300;

interface Props {
  kind: CrmKind;
  label: string;
  value: string;
  /** The starting choices: the first records in scope plus the current one. */
  options: Option[];
  /** The "none" or "choose" choice shown first, if any. */
  empty?: Option | undefined;
  /** The record's id and its name. */
  onChange: (value: string, label: string) => void;
}

/** The search's matches for `query`, or null while it is blank; a late answer is dropped. */
function useMatches(kind: CrmKind, query: string) {
  const [matches, setMatches] = useState<Option[] | null>(null);
  useEffect(() => {
    if (!query.trim()) {
      setMatches(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void answerOr(searchRecords(kind, query), () => null).then((found) => {
        if (live) setMatches(found);
      });
    }, PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, query]);
  return matches;
}

export function RecordPicker(props: Props) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Option | null>(null);
  const matches = useMatches(props.kind, query);
  const shown = matches ?? props.options;
  const current = optionOf(props.value, shown, props.options, picked);
  const options = pickerOptions({ empty: props.empty, shown, picked: current });
  return (
    <div className="flex flex-col gap-1">
      <Input
        label={t('crm.picker.search', { label: props.label })}
        type="search"
        value={query}
        maxLength={200}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      <SelectField
        label={props.label}
        value={props.value}
        options={options}
        onChange={(value) => {
          const option = optionOf(value, options);
          setPicked(option);
          props.onChange(value, option?.label ?? '');
        }}
      />
      {/* A live region without the status role, so a form's own status notice stays the only one. */}
      <p aria-live="polite" className="text-xs text-muted">
        {matches?.length === 0 ? t('crm.picker.noMatch') : ''}
      </p>
    </div>
  );
}
