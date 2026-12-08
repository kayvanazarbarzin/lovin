// A labelled multi-line field for the content forms; `dir="auto"` (default) keeps mixed
// Persian/English text in its own direction, drafts may force `rtl`/`ltr` per block (T-315).
import { useId } from 'react';

export interface TextAreaProps {
  label: string;
  value: string;
  maxLength: number;
  onChange: (value: string) => void;
  hint?: string;
  rows?: number;
  required?: boolean;
  dir?: 'auto' | 'rtl' | 'ltr';
}

export function TextArea(props: TextAreaProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {props.label}
      </label>
      <textarea
        id={id}
        dir={props.dir ?? 'auto'}
        rows={props.rows ?? 3}
        maxLength={props.maxLength}
        required={props.required}
        aria-describedby={props.hint ? hintId : undefined}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        className="rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      />
      {props.hint ? (
        <p id={hintId} className="text-sm text-muted">
          {props.hint}
        </p>
      ) : null}
    </div>
  );
}
