import { useId, type InputHTMLAttributes } from 'react';
import { cx, FOCUS } from './cx.ts';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  hint?: string;
  error?: string;
  id?: string;
}

/**
 * Labelled text input; `dir="auto"` keeps an English entry (email, URL) left-to-right. Password
 * managers stay out unless a form asks for a token, and codes (`dir="ltr"`) are not spell-checked.
 */
export function Input({ label, hint, error, id, className, ...props }: InputProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-sm font-medium text-ink">
        {label}
      </label>
      <input
        id={inputId}
        dir="auto"
        autoComplete="off"
        spellCheck={props.dir === 'ltr' ? false : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cx(
          'h-10 rounded-control border bg-surface px-3 text-start text-ink',
          error ? 'border-danger-600' : 'border-line',
          FOCUS,
          className,
        )}
        {...props}
      />
      {hint ? (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-danger-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
