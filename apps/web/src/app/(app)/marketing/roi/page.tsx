// Campaign ROI (T-329 report, T-506 page): per campaign leads, conversion, cost, cost per lead,
// credited revenue and ROI, plus the unknown bucket, under the chosen attribution model. First-
// and last-touch are always offered; linear, time-decay and position-based only while
// `feature.marketing.attribution` is on — they read stored credits, so the page says when those
// were computed and offers to recompute them. The limits of attribution are stated on the page.
import { formatDate } from '@lavin/i18n';
import {
  pickModel,
  type AttributionReport,
  type RoiReport,
} from '../../../../features/marketing/attribution-model.ts';
import {
  AttributionLimits,
  ModelPicker,
} from '../../../../features/marketing/AttributionControls.tsx';
import { refreshedText } from '../../../../features/marketing/AttributionTable.tsx';
import { RefreshCredits } from '../../../../features/marketing/RefreshCredits.tsx';
import { RoiTable } from '../../../../features/marketing/RoiTable.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import type { Session } from '../../../../lib/auth/store.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

/** The attribution report of the model (also tells whether the flag is on). */
async function loadCredits(session: Session, model: string) {
  const response = await apiFetch(session, `/reports/marketing/attribution?model=${model}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`attribution: ${response.status}`);
  return (await response.json()) as AttributionReport;
}

async function loadRoi(session: Session, model: string) {
  const response = await apiFetch(session, `/reports/marketing/roi?model=${model}`);
  if (!response.ok) throw new Error(`roi: ${response.status}`);
  return (await response.json()) as RoiReport;
}

export default async function RoiPage(props: { searchParams: Promise<{ model?: string }> }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/marketing/roi');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'marketing.analytics.view')) return <Forbidden title="roi.title" />;
  const requested = (await props.searchParams).model;
  const credits = await loadCredits(session, pickModel(requested, true));
  const model = pickModel(requested, credits !== null);
  const report = await loadRoi(session, model);
  const multi = model !== 'first_touch' && model !== 'last_touch';
  return (
    <main className="flex max-w-6xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('roi.title')}</h1>
      <section className="flex flex-col gap-3" aria-labelledby="roi-report">
        <h2 id="roi-report" className="text-lg font-semibold">
          {t(`attribution.model.${model}`)}
        </h2>
        <ModelPicker model={model} multiTouch={credits !== null} t={t} />
        <p className="text-sm">
          {t(multi ? 'roi.note.multi' : 'roi.note.basic', {
            at: formatDate(new Date(report.as_of), { locale, withTime: true }),
          })}
        </p>
        {credits ? (
          <div className="flex flex-wrap items-end gap-3">
            <p className="text-sm">{refreshedText(credits, t, locale)}</p>
            <RefreshCredits />
          </div>
        ) : null}
        <RoiTable report={report} t={t} locale={locale} />
        <AttributionLimits t={t} />
      </section>
    </main>
  );
}
