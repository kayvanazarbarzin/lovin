// One lead (T-540): its fields, the score and why, duplicate candidates (open them, or merge with
// `crm.lead.merge`), status / score / owner changes with the edit grants, the merge history and
// (T-576) a link to convert it into a deal. With `cti.call.dial` the caller can call the lead's phone
// now or at a set time (T-602).
// Outside the caller's scope the API answers 404 and the page shows "forbidden".
import type { Translate } from '@lavin/i18n';
import { notFound } from 'next/navigation';
import {
  DuplicateWarning,
  LeadFields,
  LeadHeader,
  ScorePanel,
} from '../../../../../features/crm/LeadDetail.tsx';
import { LeadActions } from '../../../../../features/crm/LeadActions.tsx';
import {
  loadAssignees,
  loadCandidates,
  loadLead,
  loadMerges,
} from '../../../../../features/crm/lead-load.ts';
import type { Lead, Person } from '../../../../../features/crm/lead-model.ts';
import { MergeHistory } from '../../../../../features/crm/MergeHistory.tsx';
import { knownNumber } from '../../../../../features/cti/schedule-call-model.ts';
import { ScheduleCallPanel } from '../../../../../features/cti/ScheduleCallPanel.tsx';
import { MeetingsSection } from '../../../../../features/meetings/MeetingsSection.tsx';
import { PluginSlot } from '../../../../../features/plugins/PluginSlot.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import type { Session } from '../../../../../lib/auth/store.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { accountOptions } from '../../../../../features/crm/load.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows, type Permissions } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function ownerLabel(lead: Lead, context: { meId?: string; people: Person[]; t: Translate }) {
  if (!lead.owner_id) return '—';
  if (lead.owner_name) return lead.owner_name;
  const known = context.people.find((person) => person.id === lead.owner_id);
  if (known) return known.name;
  return lead.owner_id === context.meId
    ? context.t('crm.lead.ownerMe')
    : context.t('crm.lead.ownerOther');
}

/** Conversion needs both grants, and a converted lead is not converted again. */
function ConvertLink(props: { lead: Lead; permissions: Permissions; t: Translate }) {
  const { lead, permissions, t } = props;
  const allowed = allows(permissions, 'crm.deal.create') && allows(permissions, 'crm.lead.edit');
  if (!allowed || lead.status === 'converted') return null;
  return (
    <a href={`/crm/leads/${lead.id}/convert`} className="self-start text-brand-700 underline">
      {t('crm.lead.convert.action')}
    </a>
  );
}

/** Calling the lead's phone now or later; a masked phone leaves the number to type. */
function LeadCalls(props: { session: Session; lead: Lead; permissions: Permissions }) {
  if (!allows(props.permissions, 'cti.call.dial')) return null;
  const related = { type: 'lead', id: props.lead.id } as const;
  return (
    <ScheduleCallPanel
      session={props.session}
      number={knownNumber(props.lead.phone)}
      related={related}
    />
  );
}

export default async function LeadPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/leads/${id}`);
  const [lead, me] = await Promise.all([loadLead(session, id), loadMe()]);
  if (!lead) return <Forbidden title="crm.leads.title" />;
  const permissions = me?.permissions ?? {};
  const canAssign = allows(permissions, 'crm.lead.assign');
  const canMerge = allows(permissions, 'crm.lead.merge');
  const canAccounts = allows(permissions, 'crm.account.view');
  const [candidates, merges, people, accounts] = await Promise.all([
    loadCandidates(session, lead),
    loadMerges(session, id),
    canAssign ? loadAssignees(session, id) : [],
    canAccounts ? accountOptions(session, lead.account_id ?? undefined) : null,
  ]);
  const account = accounts?.find((option) => option.value === lead.account_id);
  const owner = ownerLabel(lead, { ...(me ? { meId: me.id } : {}), people, t });
  const view = { t, locale };
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <LeadHeader lead={lead} t={t} />
      <DuplicateWarning lead={lead} candidates={candidates} canMerge={canMerge} {...view} />
      <LeadFields lead={lead} owner={owner} account={account} {...view} />
      <ScorePanel lead={lead} {...view} />
      <ConvertLink lead={lead} permissions={permissions} t={t} />
      {allows(permissions, 'crm.lead.edit') ? (
        <LeadActions lead={lead} people={canAssign ? people : null} accounts={accounts} />
      ) : null}
      <LeadCalls session={session} lead={lead} permissions={permissions} />
      <MeetingsSection session={session} related={{ type: 'lead', id }} />
      <MergeHistory merges={merges} canRollback={canMerge} />
      <PluginSlot slot="lead.panel" record={{ type: 'lead', id }} />
    </main>
  );
}
