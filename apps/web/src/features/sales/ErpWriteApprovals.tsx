'use client';
// ERP send approvals (T-553): each request shows the deal, the contact, the lines and totals fixed
// when it was asked; a sales manager approves it or rejects it with a reason. Their own requests
// cannot be decided here (the API refuses them too: SELF_APPROVAL).
import { formatDate, formatNumber } from '@lavin/i18n';
import { Button, DataTable } from '@lavin/ui';
import Link from 'next/link';
import { useId, useState } from 'react';
import { approveErpWrite, rejectErpWrite } from '../../app/(app)/sales/erp-writes/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { Notice, type Message } from '../crm/Notice.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { WriteOutcome } from './DealErpSection.tsx';
import { statusKey, WRITE_PROBLEMS, type ErpWrite } from './erp-write-model.ts';

function useDecision(id: string) {
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function run(approve: boolean, reason: string) {
    setBusy(true);
    const outcome = approve
      ? await settled(approveErpWrite(id))
      : await settled(rejectErpWrite(id, reason));
    setBusy(false);
    if (!outcome.ok) setMessage({ key: problemKey(WRITE_PROBLEMS, outcome), error: true });
  }
  return { message, busy, run };
}

function Lines({ write }: { write: ErpWrite }) {
  const t = useT();
  const locale = useLocale();
  const number = (value: number) => formatNumber(value, locale);
  return (
    <DataTable>
      <caption className="sr-only">{t('erpWrite.lines', { title: write.title })}</caption>
      <thead>
        <tr className="text-start text-muted">
          <th scope="col" className="p-1 text-start">
            {t('dealLines.column.product')}
          </th>
          <th scope="col" className="p-1 text-start">
            {t('dealLines.column.quantity')}
          </th>
          <th scope="col" className="p-1 text-start">
            {t('dealLines.column.unitPrice')}
          </th>
          <th scope="col" className="p-1 text-start">
            {t('dealLines.column.discount')}
          </th>
          <th scope="col" className="p-1 text-start">
            {t('dealLines.column.net')}
          </th>
        </tr>
      </thead>
      <tbody>
        {write.lines.map((line) => (
          <tr key={line.line_no} className="border-t border-line">
            <td className="p-1">{line.code ? `${line.name} (${line.code})` : line.name}</td>
            <td className="p-1">{number(line.quantity)}</td>
            <td className="p-1">{number(line.unit_price)}</td>
            <td className="p-1">{number(line.discount_percent)}</td>
            <td className="p-1">{number(line.net)}</td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

function Totals({ write }: { write: ErpWrite }) {
  const t = useT();
  const locale = useLocale();
  const money = (value: number) => `${formatNumber(value, locale)} ${write.currency ?? ''}`.trim();
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-sm" data-testid="erp-write-totals">
      <dt>{t('dealLines.total.net')}</dt>
      <dd>{money(write.net_total)}</dd>
      <dt>{t('dealLines.total.vat', { percent: write.vat_percent })}</dt>
      <dd>{money(write.vat)}</dd>
      <dt className="font-semibold">{t('dealLines.total.gross')}</dt>
      <dd className="font-semibold">{money(write.gross_total)}</dd>
    </dl>
  );
}

function Decision({ write }: { write: ErpWrite }) {
  const t = useT();
  const id = useId();
  const [reason, setReason] = useState('');
  const decision = useDecision(write.id);
  if (write.mine) return <p className="text-sm text-muted">{t('erpWrite.ownRequest')}</p>;
  const disabled = decision.busy;
  return (
    <form
      className="flex flex-col gap-2"
      aria-label={t('erpWrite.decide', { title: write.title })}
      onSubmit={(event) => {
        event.preventDefault();
        if (reason.trim()) void decision.run(false, reason);
      }}
    >
      <label htmlFor={id} className="text-sm font-medium">
        {t('erpWrite.rejectReason')}
      </label>
      <textarea
        id={id}
        maxLength={500}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        className="min-h-16 rounded-control border border-line p-2 text-sm"
      />
      <div className="flex gap-2">
        <Button onClick={() => void decision.run(true, '')} disabled={disabled}>
          {t('erpWrite.approve')}
        </Button>
        <Button type="submit" variant="danger" disabled={disabled || !reason.trim()}>
          {t('erpWrite.reject')}
        </Button>
      </div>
      <Notice message={decision.message} />
    </form>
  );
}

function Request({ write }: { write: ErpWrite }) {
  const t = useT();
  const locale = useLocale();
  return (
    <article
      aria-labelledby={`erp-write-${write.id}`}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h2 id={`erp-write-${write.id}`}>
        <Link href={`/crm/deals/${write.deal_id}`} className="underline">
          {write.title}
        </Link>
      </h2>
      <p className="text-sm text-muted">
        {t('erpWrite.contact', { name: write.contact_name })} ·{' '}
        {t('erpWrite.requestedBy', {
          name: write.requested_by ?? '—',
          date: formatDate(new Date(write.requested_at), { locale, withTime: true }),
        })}
      </p>
      <Lines write={write} />
      <Totals write={write} />
      {write.status === 'pending' ? (
        <Decision write={write} />
      ) : (
        <p className="flex gap-3 text-sm">
          <span className="font-medium">{t(statusKey(write.status))}</span>
          <WriteOutcome write={write} />
        </p>
      )}
    </article>
  );
}

export function ErpWriteApprovals({ items }: { items: ErpWrite[] }) {
  const t = useT();
  if (items.length === 0) return <p className="text-sm text-muted">{t('erpWrite.empty')}</p>;
  return (
    <div className="flex flex-col gap-4">
      {items.map((write) => (
        <Request key={write.id} write={write} />
      ))}
    </div>
  );
}
