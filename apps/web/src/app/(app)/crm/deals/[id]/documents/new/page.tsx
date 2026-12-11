// A new quote or contract for a deal (T-542): the templates offered are those the caller may
// create; the API checks the grant and the deal's scope again.
import { notFound } from 'next/navigation';
import { loadDeal } from '../../../../../../../features/crm/deal-load.ts';
import { kindOf, TEMPLATES } from '../../../../../../../features/crm/document-model.ts';
import { DocumentForm } from '../../../../../../../features/crm/DocumentForm.tsx';
import { Forbidden } from '../../../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../../../lib/api-call.ts';
import { getT } from '../../../../../../../lib/locale.ts';
import { loadMe } from '../../../../../../../lib/me.ts';
import { allows } from '../../../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function NewDocumentPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/crm/deals/${id}/documents/new`);
  const [deal, me] = await Promise.all([loadDeal(session, id), loadMe()]);
  const permissions = me?.permissions ?? {};
  const templates = TEMPLATES.filter((template) =>
    allows(permissions, `crm.${kindOf(template)}.create`),
  );
  if (!deal || templates.length === 0) return <Forbidden title="crm.documents.new" />;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href={`/crm/deals/${id}`} className="text-sm text-brand-700 underline">
          {t('crm.documents.back')}
        </a>
        <h1 className="text-xl font-semibold">
          <bdi>{deal.title ?? '—'}</bdi>
        </h1>
      </header>
      <DocumentForm dealId={id} templates={templates} />
    </main>
  );
}
