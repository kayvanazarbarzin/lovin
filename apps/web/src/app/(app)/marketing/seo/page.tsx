// SEO audit (T-512, MKT-010): the last audit of the public landing pages of the campaigns the user
// may view — title and description length, duplicates, canonical, JSON-LD, language, image alt
// text, broken internal links and orphan pages — with a fix for each finding; editors re-run it.
// While `feature.marketing.seo` is off the page says so.
import { formatDate } from '@lavin/i18n';
import type { KeywordMapping } from '../../../../features/marketing/SeoKeywords.tsx';
import { SeoReport, type SeoPage } from '../../../../features/marketing/SeoReport.tsx';
import { SeoRerun } from '../../../../features/marketing/SeoRerun.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

interface Report {
  audited_at: string | null;
  pages: SeoPage[];
}

export default async function SeoPage() {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/marketing/seo');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'marketing.campaign.view')) return <Forbidden title="seo.title" />;
  const [response, mapping] = await Promise.all([
    apiFetch(session, '/marketing/seo/audit'),
    apiFetch(session, '/marketing/seo/keywords'),
  ]);
  const report = response.ok ? ((await response.json()) as Report) : null;
  const keywords = mapping.ok ? ((await mapping.json()) as { items: KeywordMapping[] }).items : [];
  const canEdit = allows(permissions, 'marketing.campaign.edit');
  const at = report?.audited_at
    ? t('seo.audited', { at: formatDate(new Date(report.audited_at), { locale, withTime: true }) })
    : t('seo.never');
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('seo.title')}</h1>
      {report ? (
        <section className="flex flex-col gap-3" aria-labelledby="seo-pages">
          <h2 id="seo-pages" className="text-lg font-semibold">
            {t('seo.pages')}
          </h2>
          <p className="text-sm">{t('seo.note')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <p className="text-sm">{at}</p>
            {canEdit ? <SeoRerun /> : null}
          </div>
          <SeoReport pages={report.pages} keywords={keywords} canEdit={canEdit} t={t} />
        </section>
      ) : (
        <p role="status">{t(response.status === 404 ? 'seo.disabled' : 'common.error')}</p>
      )}
    </main>
  );
}
