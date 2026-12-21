// One contact (T-539): its fields, the 360 timeline (calls, cases, messages, deals, tasks,
// meetings — each item in its own source's scope) and, with the edit grant, the edit form. With
// `cti.call.dial` the caller can schedule a call to the contact's phone (T-585).
// Outside the caller's scope the API answers 404 and the page shows "forbidden".
import { notFound } from 'next/navigation';
import { accountOptions, loadRecord, loadTimeline } from '../../../../../features/crm/load.ts';
import type { CrmRecord } from '../../../../../features/crm/model.ts';
import { RecordFields, RecordHeader, Timeline } from '../../../../../features/crm/RecordDetail.tsx';
import { RecordForm } from '../../../../../features/crm/RecordForm.tsx';
import { knownNumber } from '../../../../../features/cti/schedule-call-model.ts';
import { ScheduleCallPanel } from '../../../../../features/cti/ScheduleCallPanel.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { UUID } from '../../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

/** The linked account's name, when the caller may read it. */
async function linkedAccount(session: Session, record: CrmRecord) {
  if (!record.account_id) return null;
  const account = await loadRecord(session, 'accounts', record.account_id);
  return account ? { id: account.id, name: account.name ?? '—' } : null;
}

export default async function ContactPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { id } = await props.params;
  const { cursor } = await props.searchParams;
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/contacts/${id}`);
  const [record, me] = await Promise.all([loadRecord(session, 'contacts', id), loadMe()]);
  if (!record) return <Forbidden title="crm.contacts.title" />;
  const canEdit = allows(me?.permissions ?? {}, 'crm.contact.edit');
  const canDial = allows(me?.permissions ?? {}, 'cti.call.dial');
  const [account, timeline, accounts] = await Promise.all([
    linkedAccount(session, record),
    loadTimeline(session, id, typeof cursor === 'string' ? cursor : undefined),
    canEdit ? accountOptions(session, record.account_id) : undefined,
  ]);
  const next = timeline?.next_cursor
    ? `/crm/contacts/${id}?${new URLSearchParams({ cursor: timeline.next_cursor }).toString()}`
    : null;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <RecordHeader kind="contacts" record={record} t={t} />
      <RecordFields kind="contacts" record={record} account={account} t={t} locale={locale} />
      <Timeline items={timeline?.items ?? []} next={next} t={t} locale={locale} />
      {canDial ? (
        <ScheduleCallPanel
          session={session}
          number={knownNumber(record.phone)}
          related={{ type: 'contact', id }}
        />
      ) : null}
      {canEdit ? (
        <RecordForm kind="contacts" record={record} {...(accounts ? { accounts } : {})} />
      ) : null}
    </main>
  );
}
