'use client';
// Run one organization change at a time and keep its message (T-348).
import type { MessageKey } from '@lavin/i18n';
import { useState, useTransition } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { outcomeMessage, type Done } from './model.ts';
import { settled } from '../../lib/settled.ts';

export type Run = (action: () => Promise<Done>, success: MessageKey, after?: () => void) => void;

export function useChange() {
  const t = useT();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [busy, start] = useTransition();
  const run: Run = (action, success, after) =>
    start(async () => {
      const outcome = await settled(action());
      setMessage({ ok: outcome.ok, text: outcomeMessage(outcome, success, t) });
      if (outcome.ok) after?.();
    });
  return { busy, run, message };
}
