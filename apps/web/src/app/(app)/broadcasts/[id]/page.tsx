// One broadcast (T-614): the message as it will be sent, who made it and for how many contacts; a
// second person approves it here; afterwards, how many it went to and why the others were left out.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { notFound } from 'next/navigation';
import {
  accountNames,
  loadBroadcast,
  loadBroadcasts,
} from '../../../../features/broadcasts/broadcast-load.ts';
import {
  approvalState,
  APPROVE,
  outcomes,
  SEND,
  type Broadcast,
} from '../../../../features/broadcasts/broadcast-model.ts';
import { ApproveBroadcast } from '../../../../features/broadcasts/ApproveBroadcast.tsx';
import { accountText } from '../../../../features/broadcasts/BroadcastTable.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

interface PartProps {
  broadcast: Broadcast;
  t: Translate;
  locale: Locale;
}

function Facts({ broadcast, account, t, locale }: PartProps & { account: string }) {
  const when = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  const facts = [
    [t('broadcast.status'), t(`broadcast.status.${broadcast.status}`)],
    [t('broadcast.account'), account],
    [t('broadcast.audience'), formatNumber(broadcast.contact_count, locale)],
    [t('broadcast.creator'), broadcast.created_by_name ?? '—'],
    [t('broadcast.created'), when(broadcast.created_at)],
    ...(broadcast.approved_at ? [[t('broadcast.approved'), when(broadcast.approved_at)]] : []),
  ];
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
      {facts.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="font-semibold">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Message({ broadcast, t }: PartProps) {
  return (
    <section aria-labelledby="broadcast-message" className="flex flex-col gap-2">
      <h2 id="broadcast-message">{t('broadcast.message')}</h2>
      <div className="flex max-w-2xl flex-col gap-2 rounded-control border border-line bg-surface p-4">
        {broadcast.subject ? (
          <p dir="auto" className="font-semibold">
            {broadcast.subject}
          </p>
        ) : null}
        <p dir="auto" className="break-words whitespace-pre-wrap">
          {broadcast.text}
        </p>
      </div>
    </section>
  );
}

function Outcomes({ broadcast, t, locale }: PartProps) {
  const rows = outcomes(broadcast.recipients);
  return (
    <section aria-labelledby="broadcast-outcome" className="flex flex-col gap-2">
      <h2 id="broadcast-outcome">{t('broadcast.outcome')}</h2>
      {rows.length ? (
        <dl
          data-testid="outcomes"
          className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm"
        >
          {rows.map((row) => (
            <div key={row.code} className="contents">
              <dt>{row.label ? t(row.label) : row.code}</dt>
              <dd className="font-semibold">{formatNumber(row.count, locale)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm">
          {t('broadcast.outcome.pending')}{' '}
          <a href={`/broadcasts/${broadcast.id}`} className="text-brand-700 underline">
            {t('broadcast.outcome.refresh')}
          </a>
        </p>
      )}
    </section>
  );
}

export default async function BroadcastDetailPage(props: { params: Promise<{ id: string }> }) {
  const [t, locale, { id }] = await Promise.all([getT(), getLocale(), props.params]);
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/broadcasts/${id}`);
  const me = await loadMe();
  const permissions = me?.permissions ?? {};
  const broadcast = await loadBroadcast(session, id);
  if (!broadcast) return <Forbidden title="broadcast.title" />;
  const sending = allows(permissions, SEND) ? await loadBroadcasts(session, { limit: 1 }) : null;
  const names = await accountNames(session, permissions, sending?.accounts ?? []);
  const state = approvalState(broadcast, { id: me?.id, mayApprove: allows(permissions, APPROVE) });
  const part = { broadcast, t, locale };
  return (
    <main className="flex flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/broadcasts" className="text-sm text-brand-700 underline">
          {t('broadcast.back')}
        </a>
        <h1>{t('broadcast.one')}</h1>
      </header>
      <Facts {...part} account={accountText(broadcast, names, t)} />
      <Message {...part} />
      {state === 'approve' ? <ApproveBroadcast id={id} count={broadcast.contact_count} /> : null}
      {state === 'own' ? <p role="note">{t('broadcast.approve.own')}</p> : null}
      {state === 'waiting' ? <p role="note">{t('broadcast.approve.waiting')}</p> : null}
      {state === 'approved' ? <Outcomes {...part} /> : null}
    </main>
  );
}
