'use client';
// A form of the task page (T-569): runs its server action, keeps what was typed when the API
// refuses or never answers (an alert in the user's language) and clears the form when it is done.
import { useActionState, useEffect, useRef, useTransition, type ReactNode } from 'react';
import { problemKey } from '../../lib/problems.ts';
import { answerOr } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { TASK_PROBLEMS, type FormState } from './task-model.ts';

export type FormAction = (state: FormState, form: FormData) => Promise<FormState>;

const IDLE: FormState = { status: 'idle' };

export function ActionForm(props: {
  action: FormAction;
  /** A form landmark's name; leave it out for the small per-item forms (one name each). */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const t = useT();
  const [state, run, pending] = useActionState(
    (last: FormState, data: FormData) =>
      answerOr(props.action(last, data), (problem): FormState => ({ status: 'error', problem })),
    IDLE,
  );
  const [, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.status === 'done') form.current?.reset();
  }, [state]);
  return (
    <form
      ref={form}
      aria-label={props.label}
      className={props.className}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => run(data));
      }}
    >
      <fieldset disabled={pending} className="contents">
        {props.children}
      </fieldset>
      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-danger-600">
          {t(problemKey(TASK_PROBLEMS, state.problem))}
        </p>
      ) : null}
    </form>
  );
}
