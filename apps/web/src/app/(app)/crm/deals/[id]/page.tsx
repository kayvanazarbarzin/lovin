// One deal (T-541): its fields with the stage named from the pinned pipeline version, the lost
// reason, links to the contact and account, the edit form with `crm.deal.edit`, its quotes and
// contracts (T-542), its product lines (T-554), its sends to the ERP (T-553) and the deal's own
// timeline (T-579; the contact's is on the contact page behind the link). With `cti.call.dial` the
// caller can call the deal's contact now or at a set time (T-603). Outside the caller's scope the API
// answers 404 and the page shows "forbidden".
import type { Translate } from '@lavin/i18n';
import { notFound } from 'next/navigation';
import { DealDocuments } from '../../../../../features/crm/DealDocuments.tsx';
import {
  DealFields,
  DealHeader,
  type DealContext,
} from '../../../../../features/crm/DealDetail.tsx';
import { DealForm } from '../../../../../features/crm/DealForm.tsx';
import { DealLinesSection } from '../../../../../features/crm/DealLinesSection.tsx';
import { loadDeal, loadDealBoard, loadDealLines } from '../../../../../features/crm/deal-load.ts';
import { RecordTimeline } from '../../../../../features/crm/RecordTimeline.tsx';
import { loadDealDocuments } from '../../../../../features/crm/document-load.ts';
import type { DealLines } from '../../../../../features/crm/deal-lines-model.ts';
import type { Deal } from '../../../../../features/crm/deal-model.ts';
import { knownNumber } from '../../../../../features/cti/schedule-call-model.ts';
import { ScheduleCallPanel } from '../../../../../features/cti/ScheduleCallPanel.tsx';
import { MeetingsSection } from '../../../../../features/meetings/MeetingsSection.tsx';
import { loadOwnTimeline, loadRecord, recordOptions } from '../../../../../features/crm/load.ts';
import { PluginSlot } from '../../../../../features/plugins/PluginSlot.tsx';
import { DealErpSection } from '../../../../../features/sales/DealErpSection.tsx';
import { loadDealErpWrites } from '../../../../../features/sales/erp-write-load.ts';
import type { ErpWrite } from '../../../../../features/sales/erp-write-model.ts';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { UUID } from '../../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows, type Permissions } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

async function loadContext(session: Session, deal: Deal, view: { meId?: string; t: Translate }) {
  const [board, contact, account] = await Promise.all([
    deal.pipeline_key ? loadDealBoard(session, deal.pipeline_key) : null,
    deal.contact_id ? loadRecord(session, 'contacts', deal.contact_id) : null,
    deal.account_id ? loadRecord(session, 'accounts', deal.account_id) : null,
  ]);
  const stage = board?.columns.find((column) => column.id === deal.stage_id);
  const owner = !deal.owner_id
    ? '—'
    : (deal.owner_name ??
      view.t(deal.owner_id === view.meId ? 'crm.deal.ownerMe' : 'crm.deal.ownerOther'));
  const context: DealContext = {
    pipeline: board?.name ?? deal.pipeline_key,
    stage: stage?.name ?? deal.stage_id,
    owner,
    contact: contact ? { href: `/crm/contacts/${contact.id}`, name: contact.name ?? '—' } : null,
    account: account ? { href: `/crm/accounts/${account.id}`, name: account.name ?? '—' } : null,
  };
  return { context, phone: knownNumber(contact?.phone) };
}

function editOptions(session: Session, deal: Deal) {
  return Promise.all([
    recordOptions(session, 'contacts', deal.contact_id ?? undefined),
    recordOptions(session, 'accounts', deal.account_id ?? undefined),
  ]);
}

type View = { meId?: string; t: Translate; editable: boolean; cursor?: string };

function loadParts(session: Session, deal: Deal, view: View) {
  return Promise.all([
    loadContext(session, deal, view),
    loadOwnTimeline(session, { kind: 'deal', id: deal.id }, view.cursor),
    view.editable ? editOptions(session, deal) : null,
    loadDealDocuments(session, deal.id),
    loadDealLines(session, deal.id),
    loadDealErpWrites(session, deal.id),
  ]);
}

/** The product lines (T-554), the sends to the ERP (T-553) and, with `crm.deal.edit`, the edit
 * form; lines fix the amount. */
function DealEditing(props: {
  deal: Deal;
  editable: boolean;
  parts: {
    lines: DealLines | null;
    erpWrites: ErpWrite[] | null;
    options: Awaited<ReturnType<typeof editOptions>> | null;
  };
}) {
  const { deal } = props;
  const { lines, options, erpWrites } = props.parts;
  return (
    <>
      {lines ? <DealLinesSection view={lines} editable={props.editable} /> : null}
      {erpWrites ? (
        <DealErpSection dealId={deal.id} writes={erpWrites} editable={props.editable} />
      ) : null}
      {options ? (
        <DealForm
          deal={deal}
          pipelines={[]}
          contacts={options[0]}
          accounts={options[1]}
          amountLocked={(lines?.lines.length ?? 0) > 0}
        />
      ) : null}
    </>
  );
}

/** Calling the deal's contact now or later (T-603); without a readable phone the number is typed. */
function DealCalls(props: {
  session: Session;
  dealId: string;
  number: string | null;
  permissions: Permissions;
}) {
  if (!allows(props.permissions, 'cti.call.dial')) return null;
  const related = { type: 'deal', id: props.dealId } as const;
  return <ScheduleCallPanel session={props.session} number={props.number} related={related} />;
}

export default async function DealPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ timeline?: string | string[] }>;
}) {
  const [{ id }, { timeline: cursor }] = await Promise.all([props.params, props.searchParams]);
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/deals/${id}`);
  const [deal, me] = await Promise.all([loadDeal(session, id), loadMe()]);
  if (!deal) return <Forbidden title="crm.deals.title" />;
  const permissions = me?.permissions ?? {};
  const editable = allows(permissions, 'crm.deal.edit');
  const view: View = {
    ...(me ? { meId: me.id } : {}),
    t,
    editable,
    ...(typeof cursor === 'string' ? { cursor } : {}),
  };
  const [head, timeline, options, documents, lines, writes] = await loadParts(session, deal, view);
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <DealHeader deal={deal} t={t} />
      <DealFields deal={deal} context={head.context} t={t} locale={locale} />
      <DealDocuments
        dealId={deal.id}
        documents={documents}
        can={(permission) => allows(permissions, permission)}
        t={t}
        locale={locale}
      />
      <DealEditing deal={deal} editable={editable} parts={{ lines, erpWrites: writes, options }} />
      <DealCalls session={session} dealId={deal.id} number={head.phone} permissions={permissions} />
      <MeetingsSection session={session} related={{ type: 'deal', id }} />
      {timeline ? (
        <RecordTimeline record={{ kind: 'deal', id }} page={timeline} t={t} locale={locale} />
      ) : null}
      <PluginSlot slot="deal.panel" record={{ type: 'deal', id }} />
    </main>
  );
}
