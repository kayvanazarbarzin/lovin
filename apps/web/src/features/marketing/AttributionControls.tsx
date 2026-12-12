// The model picker of the ROI and campaign pages (a plain GET form, so the choice is in the URL)
// and the note on what attribution can and cannot see (T-506): people are known from their leads
// and the campaign messages sent to their contact; anonymous clicks and other devices are not.
import type { Translate } from '@lavin/i18n';
import { ALL_MODELS, BASIC_MODELS, type AttributionModel } from './attribution-model.ts';

export function ModelPicker(props: { model: AttributionModel; multiTouch: boolean; t: Translate }) {
  const { t } = props;
  const models = props.multiTouch ? ALL_MODELS : BASIC_MODELS;
  return (
    <form className="flex flex-wrap items-end gap-2" method="get">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t('attribution.model')}
        <select
          name="model"
          defaultValue={props.model}
          className="h-10 rounded-control border border-line bg-surface px-3 text-sm"
        >
          {models.map((model) => (
            <option key={model} value={model}>
              {t(`attribution.model.${model}`)}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="h-10 rounded-control border border-line px-3 text-sm">
        {t('attribution.apply')}
      </button>
    </form>
  );
}

export function AttributionLimits({ t }: { t: Translate }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">{t('attribution.limits.title')}</summary>
      <ul className="ms-5 mt-2 list-disc">
        <li>{t('attribution.limits.identity')}</li>
        <li>{t('attribution.limits.clicks')}</li>
        <li>{t('attribution.limits.window')}</li>
        <li>{t('attribution.limits.refresh')}</li>
      </ul>
    </details>
  );
}
