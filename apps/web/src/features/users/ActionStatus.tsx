'use client';
// Run one account or group-mapping action at a time and say how it went (T-347).
import type { MessageKey } from '@lavin/i18n';
import { useState, useTransition } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { refusalMessage, type Done } from './model.ts';

type Message = { ok: boolean; text: string };

export function useAction() {
  const t = useT();
  const [message, setMessage] = useState<Message>();
  const [busy, start] = useTransition();
  const run = <T,>(action: () => Promise<Done<T>>, success: (value: T) => MessageKey) =>
    start(async () => {
      const outcome = await action();
      setMessage(
        outcome.ok
          ? { ok: true, text: t(success(outcome.value)) }
          : { ok: false, text: refusalMessage(outcome.code, t) },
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
