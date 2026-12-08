// Brand Core (T-312): brands in the caller's `content.brand.view` scope and the chosen brand's
// core versions. Steps follow the caller's grants (hints); the API decides scope, state and the
// second-approver rule.
import type { Brand, BrandUnit, CoreVersion } from '../../../../features/content/brand-model.ts';
import { BrandsView } from '../../../../features/content/BrandsView.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../lib/auth/store.ts';
import { UUID } from '../../../../lib/api-call.ts';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;

async function loadVersions(session: Session, brand: Brand | undefined) {
  if (!brand) return [];
  const response = await apiFetch(session, `/brands/${brand.id}/core/versions`);
  if (!response.ok) throw new Error(`brand core versions: ${response.status}`);
  return ((await response.json()) as { items: CoreVersion[] }).items;
}

/** Units still without a brand; only asked for managers (others would get 403). */
async function loadUnits(session: Session, canManage: boolean): Promise<BrandUnit[]> {
  if (!canManage) return [];
  const response = await apiFetch(session, '/brands/units');
  return response.ok ? ((await response.json()) as { items: BrandUnit[] }).items : [];
}

export default async function BrandsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const t = await getT();
  const { brand: chosen } = await searchParams;
  const wanted = typeof chosen === 'string' && UUID.test(chosen) ? chosen : undefined;
  const session = await requireSession(`/content/brands${wanted ? `?brand=${wanted}` : ''}`);
  const [list, me] = await Promise.all([apiFetch(session, '/brands'), loadMe()]);
  if (list.status === 403) return <Forbidden title="brand.title" />;
  if (!list.ok) throw new Error(`brands: ${list.status}`);
  const brands = ((await list.json()) as { items: Brand[] }).items;
  const brand = brands.find((item) => item.id === wanted) ?? brands[0];
  const canManage = Boolean(me?.permissions['content.brand.manage']);
  const [versions, units] = await Promise.all([
    loadVersions(session, brand),
    loadUnits(session, canManage),
  ]);
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('brand.title')}</h1>
      <BrandsView
        key={brand?.id}
        brands={brands}
        brand={brand ?? null}
        versions={versions}
        units={units}
        canManage={canManage}
      />
    </main>
  );
}
