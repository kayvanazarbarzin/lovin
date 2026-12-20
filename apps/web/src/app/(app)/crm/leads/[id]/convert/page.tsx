// Convert a lead into a deal (T-576): the deal form started from the lead, with a new contact made
// from the lead unless the user picks an existing one or none. Needs the deal create and lead edit
// grants (the API checks each call again); a lead already converted only says so.
import type { Translate } from '@lavin/i18n';
import { notFound } from 'next/navigation';
import { loadPipelines } from '../../../../../../features/crm/deal-load.ts';
import { contactFromLead } from '../../../../../../features/crm/lead-convert-model.ts';
import { loadLead } from '../../../../../../features/crm/lead-load.ts';
import type { Lead } from '../../../../../../features/crm/lead-model.ts';
import { LeadConvertForm } from '../../../../../../features/crm/LeadConvertForm.tsx';
import { accountOptions, recordOptions } from '../../../../../../features/crm/load.ts';
import { Forbidden } from '../../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../../lib/api-call.ts';
import { getT } from '../../../../../../lib/locale.ts';
import { loadMe } from '../../../../../../lib/me.ts';
import type { Session } from '../../../../../../lib/auth/store.ts';
import { allows, type Permissions } from '../../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function Header({ lead, t }: { lead: Lead; t: Translate }) {
  return (
    <header className="flex flex-col gap-1">
      <a href={`/crm/leads/${lead.id}`} className="text-sm text-brand-700 underline">
        {t('crm.lead.convert.back')}
      </a>
      <h1 className="text-xl font-semibold">{t('crm.lead.convert.title')}</h1>
    </header>
  );
}

async function formChoices(session: Session, lead: Lead, permissions: Permissions) {
  const [pipelines, contacts, accounts] = await Promise.all([
    loadPipelines(session),
    allows(permissions, 'crm.contact.view') ? recordOptions(session, 'contacts') : [],
    allows(permissions, 'crm.account.view')
      ? accountOptions(session, lead.account_id ?? undefined)
      : [],
  ]);
  return { pipelines: pipelines ?? [], contacts, accounts };
}

export default async function ConvertLeadPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/crm/leads/${id}/convert`);
  const [lead, me] = await Promise.all([loadLead(session, id), loadMe()]);
  const permissions = me?.permissions ?? {};
  const allowed = allows(permissions, 'crm.deal.create') && allows(permissions, 'crm.lead.edit');
  if (!lead || !allowed) return <Forbidden title="crm.lead.convert.title" />;
  if (lead.status === 'converted')
    return (
      <main className="flex max-w-5xl flex-col gap-6 p-6">
        <Header lead={lead} t={t} />
        <p role="status">{t('crm.lead.convert.already')}</p>
      </main>
    );
  const choices = await formChoices(session, lead, permissions);
  const canNewContact = allows(permissions, 'crm.contact.create') && contactFromLead(lead) !== null;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <Header lead={lead} t={t} />
      <LeadConvertForm lead={lead} {...choices} canNewContact={canNewContact} />
    </main>
  );
}
