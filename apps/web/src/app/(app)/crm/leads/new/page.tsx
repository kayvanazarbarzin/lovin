// Manual lead entry (T-540). The form shows only with the create grant; the API checks again.
import { LeadEntryForm } from '../../../../../features/crm/LeadEntryForm.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function NewLeadPage() {
  const t = await getT();
  await requireSession('/crm/leads/new');
  const me = await loadMe();
  if (!allows(me?.permissions ?? {}, 'crm.lead.create'))
    return <Forbidden title="crm.leads.create" />;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/crm/leads" className="text-sm text-brand-700 underline">
          {t('crm.leads.back')}
        </a>
        <h1 className="text-xl font-semibold">{t('crm.leads.new')}</h1>
      </header>
      <LeadEntryForm />
    </main>
  );
}
