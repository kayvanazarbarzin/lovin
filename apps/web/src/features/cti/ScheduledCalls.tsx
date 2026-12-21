'use client';
// The caller's scheduled calls (T-591): time, number, status and, on the personal page, the record
// each was booked from. A call still waiting has «لغو»; after a cancel the page reads the list again.
import { formatDate, type MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { cancelScheduledCall } from '../../app/(app)/cti/scheduled-actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { FormNotice, type Notice } from './FormNotice.tsx';
import { relatedLink, STATUS_KEYS, type ScheduledCall } from './scheduled-calls-model.ts';

interface Props {
  calls: ScheduledCall[];
  /** The personal page names the record; a record's own page does not. */
  showRelated?: boolean;
}

function useCancel() {
  const t = useT();
  const router = useRouter();
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  async function cancel(call: ScheduledCall) {
    setBusy(call.id);
    const outcome = await cancelScheduledCall(call.id);
    setBusy(null);
    setNotice(
      outcome.ok
        ? { kind: 'status', text: t('cti.scheduled.cancelled', { number: call.number }) }
        : { kind: 'alert', key: outcome.problem },
    );
    router.refresh();
  }
  return { notice, busy, cancel };
}

function CallRow(props: {
  call: ScheduledCall;
  showRelated: boolean;
  busy: boolean;
  onCancel: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { call } = props;
  const when = formatDate(new Date(call.due_at), { locale, withTime: true });
  const link = relatedLink(call);
  return (
    <tr>
      <td>{when}</td>
      <td dir="ltr" className="text-start font-mono">
        {call.number}
      </td>
      <td>{t(STATUS_KEYS[call.status])}</td>
      {props.showRelated ? (
        <td>{link ? <Link href={link.href}>{t(link.label)}</Link> : '—'}</td>
      ) : null}
      <td>
        {call.status === 'requested' ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={props.busy}
            aria-label={t('cti.scheduled.cancelLabel', { number: call.number, when })}
            onClick={props.onCancel}
          >
            {t('cti.scheduled.cancel')}
          </Button>
        ) : null}
      </td>
    </tr>
  );
}

const COLUMNS: MessageKey[] = [
  'cti.scheduled.when',
  'cti.scheduled.number',
  'cti.scheduled.status',
];

type TableProps = Required<Props> & {
  busy: string | null;
  onCancel: (call: ScheduledCall) => void;
};

function CallTable({ calls, showRelated, busy, onCancel }: TableProps) {
  const t = useT();
  const columns = showRelated ? [...COLUMNS, 'cti.scheduled.record' as const] : COLUMNS;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('cti.scheduled.title')}</caption>
      <thead>
        <tr>
          {columns.map((key) => (
            <th key={key} scope="col" className="text-start">
              {t(key)}
            </th>
          ))}
          <th scope="col">
            <span className="sr-only">{t('cti.scheduled.action')}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {calls.map((call) => (
          <CallRow
            key={call.id}
            call={call}
            showRelated={showRelated}
            busy={busy === call.id}
            onCancel={() => onCancel(call)}
          />
        ))}
      </tbody>
    </table>
  );
}

export function ScheduledCalls({ calls, showRelated = false }: Props) {
  const t = useT();
  const { notice, busy, cancel } = useCancel();
  return (
    <section aria-labelledby="scheduled-calls" className="flex flex-col gap-2">
      <h2 id="scheduled-calls" className="text-lg font-semibold">
        {t('cti.scheduled.title')}
      </h2>
      {calls.length === 0 ? (
        <p className="text-sm">{t('cti.scheduled.empty')}</p>
      ) : (
        <CallTable
          calls={calls}
          showRelated={showRelated}
          busy={busy}
          onCancel={(call) => void cancel(call)}
        />
      )}
      <FormNotice notice={notice} />
    </section>
  );
}
