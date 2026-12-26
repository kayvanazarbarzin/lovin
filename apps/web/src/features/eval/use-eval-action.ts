'use client';
// The busy/notice pattern of the EVAL forms and steps (T-410): runs a server action and shows the
// API's refusal as text.
import { useState } from 'react';
import type { Outcome } from '../../lib/api-call.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { evalProblemText } from './problems.ts';

export function useEvalAction() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async <T>(call: () => Promise<Outcome<T>>, onOk: (value: T) => void) => {
    setBusy(true);
    setNotice('');
    const outcome = await settled(call());
    setBusy(false);
    if (!outcome.ok) return setNotice(evalProblemText(outcome, t));
    onOk(outcome.value);
  };
  return { busy, notice, setNotice, run };
}
