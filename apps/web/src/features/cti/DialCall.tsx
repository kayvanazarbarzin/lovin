'use client';
// Call now (T-600) from the contact or case page, for a user with `cti.call.dial`: the gateway rings
// the caller's own extension, then dials the number (the contact's phone when the page knows it).
// A double click sends the same Idempotency-Key, so the phone rings once; the key changes with the
// number and after each answered request, so a later click calls again.
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { dialCall } from '../../app/(app)/cti/dial-actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { lostProblem } from '../../lib/problems.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { FormNotice, type Notice } from './FormNotice.tsx';
import { dialBody, type Related } from './schedule-call-model.ts';

interface Props {
  number: string | null;
  related: Related;
}

function useDial(props: Props) {
  const t = useT();
  const [number, setNumber] = useState(props.number ?? '');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const change = (value: string) => {
    setNumber(value);
    setKey(crypto.randomUUID());
  };
  async function submit() {
    const checked = dialBody(number, props.related);
    if (!checked.ok) return setNotice({ kind: 'alert', key: checked.problem });
    setBusy(true);
    const outcome = await answerOr(dialCall({ number, related: props.related, key }), lostProblem);
    setBusy(false);
    if (!outcome.ok) return setNotice({ kind: 'alert', key: outcome.problem });
    setKey(crypto.randomUUID());
    setNotice({ kind: 'status', text: t('cti.dial.done', { number: outcome.to }) });
  }
  return { number, change, notice, busy, submit };
}

export function DialCall(props: Props) {
  const t = useT();
  const { number, change, notice, busy, submit } = useDial(props);
  return (
    <form
      aria-label={t('cti.dial.title')}
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2>{t('cti.dial.title')}</h2>
      <Input
        label={t('cti.dial.number')}
        hint={t('cti.dial.hint')}
        dir="ltr"
        inputMode="tel"
        maxLength={64}
        required
        value={number}
        onChange={(event) => change(event.target.value)}
      />
      <div>
        <Button type="submit" disabled={busy}>
          {t('cti.dial.submit')}
        </Button>
      </div>
      <FormNotice notice={notice} />
    </form>
  );
}
