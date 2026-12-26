'use client';
// Closing a case with its resolution (T-550, E2E-02 step 6) for a user with `support.case.close`.
// The request carries the version the page holds, so someone else's change in between is a
// conflict message; the API decides scope and whether the case may still be closed.
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { closeCase } from '../../app/(app)/support/cases/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { TextArea } from '../content/TextArea.tsx';
import { Notice, type Message } from '../crm/Notice.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { RESOLUTION_MAX, validResolution, type Case } from './case-model.ts';

const CODES: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'support.case.problem.stale',
  CASE_CLOSED: 'support.case.problem.closed',
  CASE_REFUSED: 'support.case.problem.refused',
  VALIDATION_FAILED: 'support.case.problem.invalid',
};

export function CaseClose({ item }: { item: Pick<Case, 'id' | 'version'> }) {
  const t = useT();
  const router = useRouter();
  const [resolution, setResolution] = useState('');
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    const outcome = await settled(closeCase({ id: item.id, version: item.version, resolution }));
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    setMessage({ key: 'support.case.closedNow', error: false });
    router.refresh();
  }
  return (
    <form
      aria-label={t('support.case.closeTitle')}
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2>{t('support.case.closeTitle')}</h2>
      <TextArea
        label={t('support.case.resolution')}
        value={resolution}
        maxLength={RESOLUTION_MAX}
        required
        onChange={setResolution}
      />
      <div>
        <Button type="submit" disabled={busy || !validResolution(resolution)}>
          {t('support.case.close')}
        </Button>
      </div>
      <Notice message={message} />
    </form>
  );
}
