// Interface texts (T-344): a system admin overrides UI text for the whole tenant; the API needs a
// tenant-wide admin.settings.change grant and refuses everyone else.
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import type { TranslationList } from '../../../../features/translations/model.ts';
import { TranslationsAdmin } from '../../../../features/translations/TranslationsAdmin.tsx';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function TranslationsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const t = await getT();
  const session = await requireSession('/admin/translations');
  const raw = (await searchParams).q;
  const query = (typeof raw === 'string' ? raw : '').trim().slice(0, 200);
  const response = await apiFetch(
    session,
    `/admin/translations${query ? `?q=${encodeURIComponent(query)}` : ''}`,
  );
  if (response.status === 403) return <Forbidden title="translations.title" />;
  if (!response.ok) throw new Error(`translations: ${response.status}`);
  const list = (await response.json()) as TranslationList;
  return (
    <main className="flex max-w-7xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('translations.title')}</h1>
        <p className="text-sm text-muted">{t('translations.intro')}</p>
      </header>
      <TranslationsAdmin list={list} query={query} />
    </main>
  );
}
