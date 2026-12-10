// A labelled native select for plain forms (keyboard and screen readers work without extra code).
import { useId } from 'react';

export interface SelectFieldProps {
  label: string;
  /** Form field name, so the value is posted with the form. */
  name?: string;
  value: string;
  options: { value: string; label: string; disabled?: boolean }[];
  onChange: (value: string) => void;
  dir?: 'rtl' | 'ltr';
}

export function SelectField(props: SelectFieldProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {props.label}
      </label>
      <select
        id={id}
        name={props.name}
        dir={props.dir}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        className="h-10 rounded-control border border-line bg-surface px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
