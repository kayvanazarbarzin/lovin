'use client';
// Run one admin action at a time (accounts, group mappings, plugins) and say how it went (T-347).
import type { MessageKey } from '@lavin/i18n';
import { useState, useTransition } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { refusalMessage, type Done } from './model.ts';
import { settled } from '../../lib/settled.ts';

type Message = { ok: boolean; text: string };

export function useAction(refusals?: Record<string, MessageKey>) {
  const t = useT();
  const [message, setMessage] = useState<Message>();
  const [busy, start] = useTransition();
  const run = <T,>(action: () => Promise<Done<T>>, success: (value: T) => MessageKey) =>
    start(async () => {
      const outcome = await settled(action());
      setMessage(
        outcome.ok
          ? { ok: true, text: t(success(outcome.value)) }
          : { ok: false, text: refusalMessage(outcome.code, t, refusals) },
      );
    });
  return { busy, run, message };
}

export function ActionStatus({ message }: { message: Message | undefined }) {
  return (
    <p role="status" className={message?.ok === false ? 'text-danger-600' : 'text-success-600'}>
      {message?.text}
    </p>
  );
}
