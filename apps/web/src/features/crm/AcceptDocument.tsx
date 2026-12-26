'use client';
// The customer's "I accept" on a quote or contract link (T-542).
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { acceptDocument, type AcceptResult } from '../../app/d/[token]/actions.ts';
import { answerOr, type Lost } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';

type Result = AcceptResult | Lost['code'];

const TEXT: Record<Result, MessageKey> = {
  accepted: 'documentLink.accepted',
  gone: 'documentLink.gone',
  busy: 'documentLink.busy',
  error: 'common.error',
  CONNECTION_LOST: 'common.connectionLost',
  PAGE_OUTDATED: 'common.pageOutdated',
  ERROR: 'common.error',
};

export function AcceptDocument({ token }: { token: string }) {
  const t = useT();
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  if (result === 'accepted' || result === 'gone') return <p role="status">{t(TEXT[result])}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void answerOr(acceptDocument(token), (lost) => lost.code).then((outcome) => {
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
