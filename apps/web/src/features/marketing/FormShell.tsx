'use client';
// The busy/notice/submit pattern of every marketing form and step (T-326): `useAction` runs a
// server action and shows the API's refusal as text; `FormShell` is the labelled form with its
// submit button and a polite status line.
import { Button } from '@lavin/ui';
import { useState, type ReactNode } from 'react';
import type { Outcome } from '../../lib/api-call.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { marketingProblemText, type MarketingProblem } from './problems.ts';

type Refusable<T> = Outcome<T> | ({ ok: false } & MarketingProblem);

export function useAction() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async <T,>(call: () => Promise<Refusable<T>>, onOk: (value: T) => void) => {
    setBusy(true);
    setNotice('');
    const outcome = await settled(call());
    setBusy(false);
    if (!outcome.ok) return setNotice(marketingProblemText(outcome, t));
    onOk(outcome.value);
  };
  return { busy, notice, setNotice, run };
}

export interface FormShellProps {
  label: string;
  submit: string;
  busy: boolean;
  notice: string;
  onSubmit: () => void;
  children: ReactNode;
  /** One row of fields (short forms) instead of the two-column card. */
  inline?: boolean;
}

export function FormShell(props: FormShellProps) {
  const layout = props.inline
    ? 'flex flex-wrap items-end gap-2'
    : 'grid gap-3 rounded-control border border-line bg-surface p-4 md:grid-cols-2';
  return (
    <form
      aria-label={props.label}
      className={layout}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {props.children}
      <div className={props.inline ? 'flex flex-col gap-1' : 'flex flex-col gap-2 md:col-span-2'}>
        <Button
          type="submit"
          variant={props.inline ? 'secondary' : 'primary'}
          disabled={props.busy}
        >
          {props.submit}
        </Button>
        <p role="status" aria-live="polite">
          {props.notice}
        </p>
      </div>
    </form>
  );
}
