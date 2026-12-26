'use client';
// "Send to ERP" on a deal (T-553): with `crm.deal.edit` a won deal with product lines is sent for
// approval; the history shows each request's state, the proforma number once sent and why a send
// failed or was rejected. The API decides everything; the button hides once one is open or sent.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { requestErpWrite } from '../../app/(app)/crm/deals/erp-write-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { Notice, type Message } from '../crm/Notice.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  failureText,
  blocksNewRequest,
  statusKey,
  WRITE_PROBLEMS,
  type ErpWrite,
} from './erp-write-model.ts';

/** The proforma number once sent, why it failed, or why it was rejected. */
export function WriteOutcome({ write }: { write: ErpWrite }) {
  const t = useT();
  if (write.status === 'sent')
    return (
      <span>
        {t('erpWrite.proformaNumber', { number: write.proforma_number ?? '—' })}
        {write.customer_created ? ` · ${t('erpWrite.customerCreated')}` : ''}
      </span>
    );
  if (write.status === 'failed' && write.failure)
    return <span>{failureText(write.failure, t)}</span>;
  if (write.status === 'rejected')
    return <span>{t('erpWrite.rejectedBecause', { reason: write.reject_reason ?? '—' })}</span>;
  return null;
}

function History({ writes }: { writes: ErpWrite[] }) {
  const t = useT();
  const locale = useLocale();
  if (writes.length === 0) return <p className="text-sm text-muted">{t('erpWrite.none')}</p>;
  return (
    <ul className="flex flex-col gap-2 text-sm" aria-label={t('erpWrite.history')}>
      {writes.map((write) => (
        <li key={write.id} className="flex flex-wrap gap-x-3" data-testid="erp-write">
          <span className="font-medium">{t(statusKey(write.status))}</span>
          <span className="text-muted">
            {t('erpWrite.requestedBy', {
              name: write.requested_by ?? '—',
              date: formatDate(new Date(write.requested_at), { locale, withTime: true }),
            })}
          </span>
          <WriteOutcome write={write} />
        </li>
      ))}
    </ul>
  );
}

/** Shown while ERP writes are on for the tenant and the deal is in the caller's scope. */
export function DealErpSection(props: { dealId: string; writes: ErpWrite[]; editable: boolean }) {
  const t = useT();
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function request() {
    setBusy(true);
    const outcome = await settled(requestErpWrite(props.dealId));
    setBusy(false);
    setMessage(
      outcome.ok
        ? { key: 'erpWrite.requested', error: false }
        : { key: problemKey(WRITE_PROBLEMS, outcome), error: true },
    );
  }
  const canAsk = props.editable && !props.writes.some(blocksNewRequest);
  return (
    <section
      aria-labelledby="deal-erp-title"
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h2 id="deal-erp-title">{t('erpWrite.title')}</h2>
      <p className="text-sm text-muted">{t('erpWrite.intro')}</p>
      {canAsk ? (
        <div>
          <Button onClick={() => void request()} disabled={busy}>
            {t('erpWrite.send')}
          </Button>
        </div>
      ) : null}
      <Notice message={message} />
      <History writes={props.writes} />
    </section>
  );
}
