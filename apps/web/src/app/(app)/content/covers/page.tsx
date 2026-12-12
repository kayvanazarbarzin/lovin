// Cover and thumbnail maker (T-519, CNT-012): images and videos of the library in the caller's
// scope as backgrounds and the templates they can use. The API decides scope, permission and the
// `feature.content.media` flag when a cover is queued.
import type { Asset } from '../../../../features/content/asset-model.ts';
import { isBackground } from '../../../../features/content/cover-model.ts';
import { CoverEditor } from '../../../../features/content/CoverEditor.tsx';
import type { Template } from '../../../../features/content/template-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function CoversPage() {
  const t = await getT();
  const session = await requireSession('/content/covers');
  const [assets, templates] = await Promise.all([
    apiFetch(session, '/assets'),
    apiFetch(session, '/templates'),
  ]);
  if (assets.status === 403 || templates.status === 403) return <Forbidden title="cover.title" />;
  if (!assets.ok) throw new Error(`assets: ${assets.status}`);
  if (!templates.ok) throw new Error(`templates: ${templates.status}`);
  const backgrounds = ((await assets.json()) as { items: Asset[] }).items.filter(isBackground);
  const templateList = ((await templates.json()) as { items: Template[] }).items;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('cover.title')}</h1>
      <p className="text-sm">{t('cover.intro')}</p>
      <CoverEditor backgrounds={backgrounds} templates={templateList} />
    </main>
  );
}
