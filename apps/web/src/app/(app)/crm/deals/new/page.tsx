// A new deal (T-541) on the published pipeline picked on the board (`?pipeline=`). The form shows
// only with the create grant; the API checks again and places the deal on the first stage.
import { recordOptions } from '../../../../../features/crm/load.ts';
import { loadPipelines } from '../../../../../features/crm/deal-load.ts';
import { DealForm } from '../../../../../features/crm/DealForm.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function NewDealPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, search] = await Promise.all([getT(), props.searchParams]);
  const session = await requireSession('/crm/deals/new');
  const me = await loadMe();
  const permissions = me?.permissions ?? {};
  if (!allows(permissions, 'crm.deal.create')) return <Forbidden title="crm.deals.create" />;
  const [pipelines, contacts, accounts] = await Promise.all([
    loadPipelines(session),
    allows(permissions, 'crm.contact.view') ? recordOptions(session, 'contacts') : [],
    allows(permissions, 'crm.account.view') ? recordOptions(session, 'accounts') : [],
  ]);
  const asked = typeof search['pipeline'] === 'string' ? search['pipeline'] : undefined;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/crm/deals" className="text-sm text-brand-700 underline">
          {t('crm.deals.back')}
        </a>
        <h1 className="text-xl font-semibold">{t('crm.deals.new')}</h1>
      </header>
      <DealForm
        pipelines={pipelines ?? []}
        {...(asked ? { pipelineKey: asked } : {})}
        contacts={contacts}
        accounts={accounts}
      />
    </main>
  );
}
