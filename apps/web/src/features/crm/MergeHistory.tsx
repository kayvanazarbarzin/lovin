'use client';
// The merges that kept this lead (T-540, SALE-002), newest first. People with `crm.lead.merge` can
// roll a merge back; the API restores the merged leads and their tasks and audits it.
import { formatDate, formatNumber, type MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { rollbackMerge } from '../../app/(app)/crm/leads/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { LeadMerge } from './lead-model.ts';
import { Notice, type Message } from './Notice.tsx';

const CODES: Readonly<Record<string, MessageKey>> = {
  MERGE_ROLLED_BACK: 'crm.problem.rolledBack',
};

function useRollback() {
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function rollback(mergeId: string) {
    setBusy(true);
    const outcome = await rollbackMerge(mergeId);
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(CODES, outcome), error: true });
    setMessage(null);
    router.refresh();
  }
  return { rollback, message, busy };
}

const HEADS = [
  'crm.lead.merges.at',
  'crm.lead.merges.by',
  'crm.lead.merges.count',
  'crm.field.status',
] as const;

interface RowProps {
  merge: LeadMerge;
  canRollback: boolean;
  busy: boolean;
  rollback: (mergeId: string) => void;
}

function MergeRow({ merge, canRollback, busy, rollback }: RowProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <tr className="border-b border-line">
      <td className="p-2">{formatDate(new Date(merge.created_at), { locale })}</td>
      <td className="p-2">
        <bdi>{merge.merged_by_name ?? '—'}</bdi>
      </td>
      <td className="p-2">{formatNumber(merge.merged_lead_ids.length, locale)}</td>
      <td className="p-2">{t(`crm.mergeStatus.${merge.status}`)}</td>
      <td className="p-2">
        {canRollback && merge.status === 'merged' ? (
          <Button type="button" disabled={busy} onClick={() => rollback(merge.id)}>
            {t('crm.lead.merges.rollback')}
          </Button>
        ) : null}
      </td>
    </tr>
  );
}

function MergeTable(props: Omit<RowProps, 'merge'> & { merges: LeadMerge[] }) {
  const t = useT();
  const { merges, ...rest } = props;
  return (
    <table className="w-full max-w-3xl text-sm">
      <caption className="sr-only">{t('crm.lead.merges.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          {HEADS.map((key) => (
            <th key={key} className="p-2 text-start">
              {t(key)}
            </th>
          ))}
          <th className="p-2 text-start">
            <span className="sr-only">{t('crm.lead.merges.rollback')}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {merges.map((merge) => (
          <MergeRow key={merge.id} merge={merge} {...rest} />
        ))}
      </tbody>
    </table>
  );
}

export function MergeHistory(props: { merges: LeadMerge[]; canRollback: boolean }) {
  const t = useT();
  const { rollback, message, busy } = useRollback();
  return (
    <section aria-labelledby="merges-title" className="flex flex-col gap-2">
      <h2 id="merges-title" className="font-semibold">
        {t('crm.lead.merges.title')}
      </h2>
      {props.merges.length === 0 ? (
        <p className="text-sm text-muted">{t('crm.lead.merges.none')}</p>
      ) : (
        <MergeTable
          merges={props.merges}
          canRollback={props.canRollback}
          busy={busy}
          rollback={(mergeId) => void rollback(mergeId)}
        />
      )}
      <Notice message={message} />
    </section>
  );
}
