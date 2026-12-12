// The campaign page's attribution section (T-506, behind `feature.marketing.attribution`): the
// campaign's credited deals, touches and revenue per channel under the chosen model, when the
// credits were computed, a recompute button and the limits of attribution.
import type { Locale, Translate } from '@lavin/i18n';
import type { AttributionModel, AttributionReport } from './attribution-model.ts';
import { AttributionLimits, ModelPicker } from './AttributionControls.tsx';
import { AttributionTable, refreshedText } from './AttributionTable.tsx';
import { RefreshCredits } from './RefreshCredits.tsx';

export function CampaignAttribution(props: {
  report: AttributionReport;
  model: AttributionModel;
  t: Translate;
  locale: Locale;
}) {
  const { report, t, locale } = props;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="campaign-attribution">
      <h2 id="campaign-attribution" className="text-lg font-semibold">
        {t('attribution.title')}
      </h2>
      <ModelPicker model={props.model} multiTouch t={t} />
      <div className="flex flex-wrap items-end gap-3">
        <p className="text-sm">{refreshedText(report, t, locale)}</p>
        <RefreshCredits />
      </div>
      <AttributionTable campaign={report.campaigns[0]} t={t} locale={locale} />
      <AttributionLimits t={t} />
    </section>
  );
}
