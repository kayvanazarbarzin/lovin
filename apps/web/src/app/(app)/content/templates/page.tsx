// Template studio (T-317): templates of the brands in the caller's scope; template managers create
// and change them. The API decides scope and permission; the form only follows the grant (hint).
import type { Brand } from '../../../../features/content/brand-model.ts';
import type { Template } from '../../../../features/content/template-model.ts';
import { TemplatesView } from '../../../../features/content/TemplatesView.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function TemplatesPage() {
  const t = await getT();
  const session = await requireSession('/content/templates');
  const [list, brands, me] = await Promise.all([
    apiFetch(session, '/templates'),
    apiFetch(session, '/brands'),
    loadMe(),
  ]);
  if (list.status === 403) return <Forbidden title="template.title" />;
  if (!list.ok) throw new Error(`templates: ${list.status}`);
  if (!brands.ok) throw new Error(`brands: ${brands.status}`);
  const templates = ((await list.json()) as { items: Template[] }).items;
  const brandList = ((await brands.json()) as { items: Brand[] }).items;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('template.title')}</h1>
      <TemplatesView
        templates={templates}
        brands={brandList}
        canManage={Boolean(me?.permissions['content.template.manage'])}
      />
    </main>
  );
}
