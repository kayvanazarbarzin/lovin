'use client';
import { Input } from '@lavin/ui';
import { useId } from 'react';

/** The tenant's customer groups as key → name; `null` when the user may not list them. */
export type GroupChoices = { value: string; label: string }[] | null;

interface Props {
  label: string;
  /** The option for no group, such as "all customers". */
  empty: string;
  value: string;
  groups: GroupChoices;
  onChange: (key: string) => void;
}

/**
 * A customer group in a rule (T-538): picked from the tenant's groups, or its key typed when the
 * list is not readable (the API refuses an unknown key). A key no longer listed stays visible.
 */
export function GroupSelect({ label, empty, value, groups, onChange }: Props) {
  const id = useId();
  if (!groups) {
    const typed = (text: string) => onChange(text.trim());
    return <Input label={label} dir="ltr" value={value} onChange={(e) => typed(e.target.value)} />;
  }
  const kept = !value || groups.some((group) => group.value === value) ? [] : [value];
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
        {groups.map((group) => (
          <option key={group.value} value={group.value}>
            {group.label}
          </option>
        ))}
        {kept.map((key) => (
          <option key={key} value={key}>
            {key}
          </option>
        ))}
      </select>
    </div>
  );
}
