// One lead (T-540): its fields, the score and why, duplicate candidates (open them, or merge with
// `crm.lead.merge`), status / score / owner changes with the edit grants, the merge history and
// (T-576) a link to convert it into a deal. With `cti.call.dial` the caller can call the lead's phone
// now or at a set time (T-602). Its own timeline (T-610) pages with `?timeline=<cursor>`.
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
import { RecordTimeline } from '../../../../../features/crm/RecordTimeline.tsx';
import { knownNumber } from '../../../../../features/cti/schedule-call-model.ts';
import { ScheduleCallPanel } from '../../../../../features/cti/ScheduleCallPanel.tsx';
import { MeetingsSection } from '../../../../../features/meetings/MeetingsSection.tsx';
import { PluginSlot } from '../../../../../features/plugins/PluginSlot.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import type { Session } from '../../../../../lib/auth/store.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { accountOptions, loadOwnTimeline } from '../../../../../features/crm/load.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows, type Permissions } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

type Can = (permission: string) => boolean;
type Cursor = string | string[] | undefined;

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

/** The page's reads next to the lead itself; people and accounts only for who may choose them. */
function loadParts(session: Session, lead: Lead, view: { can: Can; cursor: Cursor }) {
  const { can } = view;
  const cursor = typeof view.cursor === 'string' ? view.cursor : undefined;
  return Promise.all([
    loadCandidates(session, lead),
    loadMerges(session, lead.id),
    can('crm.lead.assign') ? loadAssignees(session, lead.id) : null,
    can('crm.account.view') ? accountOptions(session, lead.account_id ?? undefined) : null,
    loadOwnTimeline(session, { kind: 'lead', id: lead.id }, cursor),
  ]);
}

export default async function LeadPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ timeline?: Cursor }>;
}) {
  const [{ id }, { timeline: cursor }] = await Promise.all([props.params, props.searchParams]);
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/leads/${id}`);
  const [lead, me] = await Promise.all([loadLead(session, id), loadMe()]);
  if (!lead) return <Forbidden title="crm.leads.title" />;
  const permissions = me?.permissions ?? {};
  const can: Can = (permission) => allows(permissions, permission);
  const parts = await loadParts(session, lead, { can, cursor });
  const [candidates, merges, people, accounts, timeline] = parts;
  const account = accounts?.find((option) => option.value === lead.account_id);
  const owner = ownerLabel(lead, { ...(me ? { meId: me.id } : {}), people: people ?? [], t });
  const view = { t, locale };
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <LeadHeader lead={lead} t={t} />
      <DuplicateWarning
        lead={lead}
        candidates={candidates}
        canMerge={can('crm.lead.merge')}
        {...view}
      />
      <LeadFields lead={lead} owner={owner} account={account} {...view} />
      <ScorePanel lead={lead} {...view} />
      <ConvertLink lead={lead} permissions={permissions} t={t} />
      {can('crm.lead.edit') ? (
        <LeadActions lead={lead} people={people} accounts={accounts} />
      ) : null}
      <LeadCalls session={session} lead={lead} permissions={permissions} />
      <MeetingsSection session={session} related={{ type: 'lead', id }} />
      {timeline ? <RecordTimeline record={{ kind: 'lead', id }} page={timeline} {...view} /> : null}
      <MergeHistory merges={merges} canRollback={can('crm.lead.merge')} />
      <PluginSlot slot="lead.panel" record={{ type: 'lead', id }} />
    </main>
  );
}
