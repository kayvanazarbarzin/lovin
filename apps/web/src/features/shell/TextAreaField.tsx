// A labelled multi-line text field; `dir="auto"` keeps Persian and English text readable.
import { useId } from 'react';

export interface TextAreaFieldProps {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  rows?: number;
  maxLength: number;
  readOnly?: boolean;
}

export function TextAreaField(props: TextAreaFieldProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {props.label}
      </label>
      <textarea
        id={id}
        dir="auto"
        rows={props.rows ?? 3}
        maxLength={props.maxLength}
        readOnly={props.readOnly}
        value={props.value}
        onChange={(event) => props.onChange?.(event.target.value)}
        className="rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink read-only:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      />
    </div>
  );
}
