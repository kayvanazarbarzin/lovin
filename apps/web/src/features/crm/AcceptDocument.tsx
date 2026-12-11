'use client';
// The customer's "I accept" on a quote or contract link (T-542).
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { acceptDocument, type AcceptResult } from '../../app/d/[token]/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';

const TEXT = {
  accepted: 'documentLink.accepted',
  gone: 'documentLink.gone',
  busy: 'documentLink.busy',
  error: 'common.error',
} as const;

export function AcceptDocument({ token }: { token: string }) {
  const t = useT();
  const [result, setResult] = useState<AcceptResult | null>(null);
  const [busy, setBusy] = useState(false);
  if (result === 'accepted' || result === 'gone') return <p role="status">{t(TEXT[result])}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void acceptDocument(token).then((outcome) => {
              setResult(outcome);
              setBusy(false);
            });
          }}
        >
          {t('documentLink.accept')}
        </Button>
      </div>
      {result ? (
        <p role="alert" className="text-sm text-danger-600">
          {t(TEXT[result])}
        </p>
      ) : null}
    </div>
  );
}
