// One quote or contract of a deal (T-542): the approval state of the latest version (the page
// reads again while the approval worker is on it), the manager's decision with the approve grant,
// the customer link with the send grant, a new version with the edit grant, and every version
// with its PDF. Outside the caller's scope the API answers 404 and the page shows "forbidden".
import { notFound } from 'next/navigation';
import {
  CustomerLink,
  Decision,
  SettlingRefresh,
} from '../../../../../../../features/crm/DocumentActions.tsx';
import {
  DocumentHeader,
  DocumentStatus,
  VersionHistory,
} from '../../../../../../../features/crm/DocumentDetail.tsx';
import { DocumentForm } from '../../../../../../../features/crm/DocumentForm.tsx';
import { loadDocument, loadVersions } from '../../../../../../../features/crm/document-load.ts';
import { documentActions, settling } from '../../../../../../../features/crm/document-model.ts';
import { Forbidden } from '../../../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../../../../lib/locale.ts';
import { loadMe } from '../../../../../../../lib/me.ts';
import { allows } from '../../../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function DocumentPage(props: {
  params: Promise<{ id: string; documentId: string }>;
}) {
  const { id: dealId, documentId } = await props.params;
  if (!UUID.test(dealId) || !UUID.test(documentId)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/deals/${dealId}/documents/${documentId}`);
  const [document, me] = await Promise.all([loadDocument(session, documentId), loadMe()]);
  if (!document) return <Forbidden title="crm.documents.title" />;
  const versions = await loadVersions(session, documentId);
  const permissions = me?.permissions ?? {};
  const can = documentActions(document, (permission) => allows(permissions, permission));
  const target = { id: document.id, version: document.version };
  const view = { dealId, t, locale };
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      {settling(document.state) ? <SettlingRefresh /> : null}
      <DocumentHeader {...view} document={document} />
      <DocumentStatus {...view} document={document} />
      {can.decide ? <Decision target={target} /> : null}
      {can.send ? <CustomerLink target={target} issued={document.state !== 'ready'} /> : null}
      {can.revise ? (
        <DocumentForm key={document.version} dealId={dealId} templates={[]} document={document} />
      ) : null}
      <VersionHistory {...view} versions={versions} />
    </main>
  );
}
