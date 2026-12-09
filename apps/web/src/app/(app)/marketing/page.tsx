// Marketing workspaces (T-326): the workspaces in the caller's campaign-view scope and, for holders
// of `marketing.campaign.create`, a form for a new one. A workspace belongs to a business unit; the
// units offered are those of the brands the caller sees (one brand per unit), and the API decides.
import type { Brand } from '../../../features/content/brand-model.ts';
import type { Workspace } from '../../../features/marketing/campaign-model.ts';
import { WorkspacesView } from '../../../features/marketing/WorkspacesView.tsx';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { getT } from '../../../lib/locale.ts';
import { loadMe } from '../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function MarketingPage() {
  const t = await getT();
  const session = await requireSession('/marketing');
  const [list, me] = await Promise.all([apiFetch(session, '/marketing/workspaces'), loadMe()]);
  if (list.status === 403) return <Forbidden title="marketing.title" />;
  if (!list.ok) throw new Error(`workspaces: ${list.status}`);
  const workspaces = ((await list.json()) as { items: Workspace[] }).items;
  const canCreate = Boolean(me?.permissions['marketing.campaign.create']);
  const brands =
    canCreate && me?.permissions['content.brand.view'] ? await apiFetch(session, '/brands') : null;
  const units = brands?.ok
    ? ((await brands.json()) as { items: Brand[] }).items.map((brand) => ({
        id: brand.business_unit_id,
        name: brand.name,
      }))
    : [];
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('marketing.title')}</h1>
      <WorkspacesView workspaces={workspaces} units={units} canCreate={canCreate} />
    </main>
  );
}
