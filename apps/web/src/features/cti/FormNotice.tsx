'use client';
// The outcome line under a form of the call-center admin page (T-582): a polite status after a
// save, an alert with the problem's text after a refusal.
import type { MessageKey } from '@lavin/i18n';
import { useT } from '../shell/LocaleProvider.tsx';

export type Notice = { kind: 'status'; text: string } | { kind: 'alert'; key: MessageKey } | null;

export function FormNotice({ notice }: { notice: Notice }) {
  const t = useT();
  return (
    <>
      <p aria-live="polite" className="text-sm">
        {notice?.kind === 'status' ? notice.text : null}
      </p>
      {notice?.kind === 'alert' ? (
        <p role="alert" className="text-sm text-danger-600">
          {t(notice.key)}
        </p>
      ) : null}
    </>
  );
}
