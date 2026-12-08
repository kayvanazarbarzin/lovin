// Creative briefs (T-313): briefs in the caller's brand-view scope and a form for brands in the
// draft scope (the API decides).
import type { Brand } from '../../../../features/content/brand-model.ts';
import { BriefsView } from '../../../../features/content/BriefsView.tsx';
import type { Brief } from '../../../../features/content/idea-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

export default async function BriefsPage() {
  const t = await getT();
  const session = await requireSession('/content/briefs');
  const [list, brands, me] = await Promise.all([
    apiFetch(session, '/briefs'),
    apiFetch(session, '/brands'),
    loadMe(),
  ]);
  if (list.status === 403) return <Forbidden title="brief.title" />;
  if (!list.ok) throw new Error(`briefs: ${list.status}`);
  const briefs = ((await list.json()) as { items: Brief[] }).items;
  const units = brands.ok ? ((await brands.json()) as { items: Brand[] }).items : [];
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('brief.title')}</h1>
      <BriefsView
        briefs={briefs}
        brands={units}
        canCreate={Boolean(me?.permissions['content.draft.create'])}
      />
    </main>
  );
}
