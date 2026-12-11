// One deal (T-541): its fields with the stage named from the pinned pipeline version, the lost
// reason, links to the contact and account, the contact's 360 timeline, and the edit form with
// `crm.deal.edit`. Outside the caller's scope the API answers 404 and the page shows "forbidden".
// Quotes and contracts on this page come with T-542.
import type { Translate } from '@lavin/i18n';
import { notFound } from 'next/navigation';
import {
  DealFields,
  DealHeader,
  type DealContext,
} from '../../../../../features/crm/DealDetail.tsx';
import { DealForm } from '../../../../../features/crm/DealForm.tsx';
import { loadDeal, loadDealBoard } from '../../../../../features/crm/deal-load.ts';
import type { Deal } from '../../../../../features/crm/deal-model.ts';
import { loadRecord, loadTimeline, recordOptions } from '../../../../../features/crm/load.ts';
import { Timeline } from '../../../../../features/crm/RecordDetail.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { UUID } from '../../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

async function loadContext(session: Session, deal: Deal, view: { meId?: string; t: Translate }) {
  const [board, contact, account] = await Promise.all([
    loadDealBoard(session, deal.pipeline_key),
    deal.contact_id ? loadRecord(session, 'contacts', deal.contact_id) : null,
    deal.account_id ? loadRecord(session, 'accounts', deal.account_id) : null,
  ]);
  const stage = board?.columns.find((column) => column.id === deal.stage_id);
  const owner = !deal.owner_id
    ? '—'
    : view.t(deal.owner_id === view.meId ? 'crm.deal.ownerMe' : 'crm.deal.ownerOther');
  const context: DealContext = {
    pipeline: board?.name ?? deal.pipeline_key,
    stage: stage?.name ?? deal.stage_id,
    owner,
    contact: contact ? { href: `/crm/contacts/${contact.id}`, name: contact.name ?? '—' } : null,
    account: account ? { href: `/crm/accounts/${account.id}`, name: account.name ?? '—' } : null,
  };
  return context;
}

function editOptions(session: Session, deal: Deal) {
  return Promise.all([
    recordOptions(session, 'contacts', deal.contact_id ?? undefined),
    recordOptions(session, 'accounts', deal.account_id ?? undefined),
  ]);
}

export default async function DealPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/deals/${id}`);
  const [deal, me] = await Promise.all([loadDeal(session, id), loadMe()]);
  if (!deal) return <Forbidden title="crm.deals.title" />;
  const canEdit = allows(me?.permissions ?? {}, 'crm.deal.edit');
  const [context, timeline, options] = await Promise.all([
    loadContext(session, deal, { ...(me ? { meId: me.id } : {}), t }),
    deal.contact_id ? loadTimeline(session, deal.contact_id) : null,
    canEdit ? editOptions(session, deal) : null,
  ]);
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <DealHeader deal={deal} t={t} />
      <DealFields deal={deal} context={context} t={t} locale={locale} />
      {options ? (
        <DealForm deal={deal} pipelines={[]} contacts={options[0]} accounts={options[1]} />
      ) : null}
      {timeline ? (
        <Timeline
          items={timeline.items}
          next={timeline.next_cursor && context.contact ? context.contact.href : null}
          t={t}
          locale={locale}
        />
      ) : null}
    </main>
  );
}
