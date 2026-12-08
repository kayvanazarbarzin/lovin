// Asset library (T-314): assets in the caller's `content.asset.view` scope, filtered by tag, kind
// or title; upload into a business unit that has a brand (the API checks the upload scope).
import type { Brand } from '../../../../features/content/brand-model.ts';
import { filterQuery, type Asset } from '../../../../features/content/asset-model.ts';
import { AssetsView } from '../../../../features/content/AssetsView.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

export default async function AssetsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const t = await getT();
  const given = await searchParams;
  const filter = { tag: text(given['tag']), kind: text(given['kind']), q: text(given['q']) };
  const query = filterQuery(filter);
  const session = await requireSession(`/content/assets${query ? `?${query}` : ''}`);
  const [list, brands, me] = await Promise.all([
    apiFetch(session, `/assets${query ? `?${query}` : ''}`),
    apiFetch(session, '/brands'),
    loadMe(),
  ]);
  if (list.status === 403) return <Forbidden title="asset.title" />;
  if (!list.ok) throw new Error(`assets: ${list.status}`);
  const assets = ((await list.json()) as { items: Asset[] }).items;
  const units = brands.ok ? ((await brands.json()) as { items: Brand[] }).items : [];
  const permissions = me?.permissions ?? {};
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('asset.title')}</h1>
      <AssetsView
        assets={assets}
        filter={filter}
        brands={units}
        csrf={session.csrf}
        canUpload={Boolean(permissions['content.asset.upload'])}
        canDelete={Boolean(permissions['content.asset.delete'])}
      />
    </main>
  );
}
