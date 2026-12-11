// Merging a duplicate into this lead (T-540): only with `crm.lead.merge` (otherwise the forbidden
// page, before anything is read); both leads must be in the caller's scope.
import { notFound } from 'next/navigation';
import { loadLead } from '../../../../../../features/crm/lead-load.ts';
import { MergeForm } from '../../../../../../features/crm/MergeForm.tsx';
import { Forbidden } from '../../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../../lib/api-call.ts';
import { getT } from '../../../../../../lib/locale.ts';
import { loadMe } from '../../../../../../lib/me.ts';
import { allows } from '../../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function MergeLeadPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, search] = await Promise.all([props.params, props.searchParams]);
  const other = typeof search['with'] === 'string' ? search['with'] : '';
  if (!UUID.test(id) || !UUID.test(other) || id === other) notFound();
  const t = await getT();
  const session = await requireSession(`/crm/leads/${id}/merge?with=${other}`);
  const me = await loadMe();
  if (!allows(me?.permissions ?? {}, 'crm.lead.merge'))
    return <Forbidden title="crm.merge.title" />;
  const [kept, duplicate] = await Promise.all([loadLead(session, id), loadLead(session, other)]);
  if (!kept || !duplicate) return <Forbidden title="crm.merge.title" />;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href={`/crm/leads/${id}`} className="text-sm text-brand-700 underline">
          {t('crm.leads.back')}
        </a>
        <h1 className="text-xl font-semibold">{t('crm.merge.title')}</h1>
      </header>
      <MergeForm kept={kept} duplicate={duplicate} />
    </main>
  );
}
