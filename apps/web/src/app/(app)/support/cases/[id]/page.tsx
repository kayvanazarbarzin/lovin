// One support case (T-550): its fields, SLA due and references, closing it with a resolution for a
// user with `support.case.close`, and the plugins' `case.panel` slot. Outside the caller's scope the
// API answers 404 and the page shows "forbidden" — and no plugin frame, which the slot API refuses
// too (T-547). The recording row plays the call for a user with `cti.recording.view` (T-571).
// With `cti.call.dial` the caller can schedule a call back (T-585) and sees, and can cancel, the
// calls they booked from this case (T-591). A caller with
// `crm.contact.view` sees the case's contact as a link, and the call form starts with its phone
// unless the field policy masks it (T-588); the contact API checks its own scope.
import type { Translate } from '@lavin/i18n';
import { notFound } from 'next/navigation';
import { loadRecord } from '../../../../../features/crm/load.ts';
import { knownNumber } from '../../../../../features/cti/schedule-call-model.ts';
import { ScheduleCallPanel } from '../../../../../features/cti/ScheduleCallPanel.tsx';
import { CaseClose } from '../../../../../features/support/CaseClose.tsx';
import { CaseFields, CaseHeader } from '../../../../../features/support/CaseDetail.tsx';
import type { Case } from '../../../../../features/support/case-model.ts';
import { loadCase } from '../../../../../features/support/case-load.ts';
import { PluginSlot } from '../../../../../features/plugins/PluginSlot.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import type { Session } from '../../../../../lib/auth/store.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function assigneeLabel(assigneeId: string | null, meId: string | undefined, t: Translate) {
  if (!assigneeId) return t('support.case.unassigned');
  return assigneeId === meId ? t('support.case.assigneeMe') : t('support.case.assigneeOther');
}

/** The case's contact, when the caller may read it. */
async function caseContact(session: Session, item: Case, canView: boolean) {
  if (!canView || !item.contact_id) return null;
  return loadRecord(session, 'contacts', item.contact_id);
}

export default async function CasePage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/support/cases/${id}`);
  const [item, me] = await Promise.all([loadCase(session, id), loadMe()]);
  if (!item) return <Forbidden title="support.cases.title" />;
  const assignee = assigneeLabel(item.assignee_id, me?.id, t);
  const permissions = me?.permissions ?? {};
  const canClose = item.status !== 'closed' && allows(permissions, 'support.case.close');
  const recording = {
    play: allows(permissions, 'cti.recording.view'),
    download: allows(permissions, 'cti.recording.download'),
  };
  const canDial = allows(permissions, 'cti.call.dial');
  const record = await caseContact(session, item, allows(permissions, 'crm.contact.view'));
  const contact = record ? { id: record.id, name: record.name ?? '—' } : null;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <CaseHeader item={item} t={t} locale={locale} />
      <CaseFields
        item={item}
        assignee={assignee}
        recording={recording}
        contact={contact}
        t={t}
        locale={locale}
      />
      {canClose ? <CaseClose item={item} /> : null}
      {canDial ? (
        <ScheduleCallPanel
          session={session}
          number={knownNumber(record?.phone)}
          related={{ type: 'case', id }}
        />
      ) : null}
      <PluginSlot slot="case.panel" record={{ type: 'case', id }} />
    </main>
  );
}
