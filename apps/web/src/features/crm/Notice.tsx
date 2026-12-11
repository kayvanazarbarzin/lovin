'use client';
// A form's outcome line on the lead pages (T-540): an alert for a problem, a status for success.
import type { MessageKey } from '@lavin/i18n';
import { useT } from '../shell/LocaleProvider.tsx';

export type Message = { key: MessageKey; error: boolean } | null;

export function Notice({ message }: { message: Message }) {
  const t = useT();
  if (!message) return null;
  return (
    <p
      role={message.error ? 'alert' : 'status'}
      className={message.error ? 'text-sm text-danger-600' : 'text-sm text-success-600'}
    >
      {t(message.key)}
    </p>
  );
}
