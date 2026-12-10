'use client';
// A labelled file input with a hint (T-410); the chosen file is handed to the form.
import { useId } from 'react';

export interface FileFieldProps {
  label: string;
  hint: string;
  accept: string;
  onFile: (file: File | null) => void;
  /** Spans both columns of the form card. */
  wide?: boolean;
}

export function FileField(props: FileFieldProps) {
  const id = useId();
  return (
    <div className={props.wide ? 'flex flex-col gap-1 md:col-span-2' : 'flex flex-col gap-1'}>
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {props.label}
      </label>
      <input
        id={id}
        type="file"
        accept={props.accept}
        onChange={(event) => props.onFile(event.target.files?.[0] ?? null)}
        className="text-sm"
      />
      <p className="text-xs text-muted">{props.hint}</p>
    </div>
  );
}
