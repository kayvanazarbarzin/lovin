// Content drafts (T-315): drafts in the caller's view scope; new drafts for brands in the create
// scope open the editor at /content/drafts/{id}.
import type { Brand } from '../../../../features/content/brand-model.ts';
import type { Draft } from '../../../../features/content/draft-model.ts';
import { DraftsView } from '../../../../features/content/DraftsView.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function DraftsPage() {
  const t = await getT();
  const session = await requireSession('/content/drafts');
  const list = await apiFetch(session, '/drafts');
  if (list.status === 403) return <Forbidden title="draft.title" />;
  if (!list.ok) throw new Error(`drafts: ${list.status}`);
  const drafts = ((await list.json()) as { items: Draft[] }).items;
  const [brandsResponse, me] = await Promise.all([apiFetch(session, '/brands'), loadMe()]);
  const brands = brandsResponse.ok
    ? ((await brandsResponse.json()) as { items: Brand[] }).items
    : [];
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('draft.title')}</h1>
      <DraftsView
        drafts={drafts}
        brands={brands}
        canCreate={Boolean(me?.permissions['content.draft.create'])}
      />
    </main>
  );
}
