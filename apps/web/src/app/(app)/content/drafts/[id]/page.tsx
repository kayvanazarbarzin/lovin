// One content draft (T-315): editor, channel preview, versions with diff/rollback and comments.
// A draft outside the caller's scope is "not found", like the API answers.
import { notFound } from 'next/navigation';
import type { Asset } from '../../../../../features/content/asset-model.ts';
import {
  canEditDraft,
  type DraftComment,
  type DraftDetail,
  type VersionMeta,
} from '../../../../../features/content/draft-model.ts';
import { DraftView } from '../../../../../features/content/DraftView.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../../lib/auth/store.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

async function items<T>(session: Session, path: string): Promise<T[]> {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as { items: T[] }).items : [];
}

export default async function DraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/content/drafts/${id}`);
  const response = await apiFetch(session, `/drafts/${id}`);
  if (response.status === 403) return <Forbidden title="draft.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`draft: ${response.status}`);
  const draft = (await response.json()) as DraftDetail;
  const me = await loadMe();
  const permissions = me?.permissions ?? {};
  // Viewers may lack the asset library; asking anyway would audit a denied call per page view.
  const [versions, comments, assets] = await Promise.all([
    items<VersionMeta>(session, `/drafts/${id}/versions`),
    items<DraftComment>(session, `/drafts/${id}/comments`),
    permissions['content.asset.view'] ? items<Asset>(session, '/assets?kind=image') : [],
  ]);
  const images = assets.filter(
    (asset) => asset.business_unit_id === draft.business_unit_id && !asset.licence_expired,
  );
  const can = {
    edit: canEditDraft(permissions['content.draft.edit'], draft, me?.id),
    comment: Boolean(permissions['content.draft.comment']),
  };
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold" dir="auto">
        {draft.title}
      </h1>
      <DraftView {...{ draft, versions, comments, images, can }} userId={me?.id} />
    </main>
  );
}
