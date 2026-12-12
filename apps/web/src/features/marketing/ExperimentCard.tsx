'use client';
// One A/B experiment on the campaign page (T-511): its variants with live exposures, conversions
// and rates; "not significant yet" until every arm has its sample; once stopped, the locked result
// with each variant's difference from the baseline and its confidence interval. Editors start a
// draft and stop a running experiment.
import { Button } from '@lavin/ui';
import { stepExperiment } from '../../app/(app)/marketing/experiment-actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { percent, stateOf, type Experiment } from './experiment-model.ts';
import { useAction } from './FormShell.tsx';

const cell = 'p-2 text-start align-top';
const number = (value: number | null, locale: string) =>
  value === null ? '—' : new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US').format(value);

function Counts({ experiment }: { experiment: Experiment }) {
  const t = useT();
  const locale = useLocale();
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('experiment.counts', { name: experiment.name })}</caption>
      <thead>
        <tr className="border-b border-line">
          <th className={cell}>{t('experiment.col.variant')}</th>
          <th className={cell}>{t('experiment.col.exposures')}</th>
          <th className={cell}>{t(`experiment.col.conversions.${experiment.metric}`)}</th>
          <th className={cell}>{t('experiment.col.rate')}</th>
        </tr>
      </thead>
      <tbody>
        {experiment.variants.map((variant) => (
          <tr key={variant.key} className="border-b border-line">
            <th scope="row" className={cell} dir="auto">
              {variant.baseline ? t('experiment.baseline') : t('experiment.challenger')}:{' '}
              {variant.text}
            </th>
            <td className={cell}>{number(variant.exposures, locale)}</td>
            <td className={cell}>{number(variant.conversions, locale)}</td>
            <td className={cell}>{number(percent(variant.rate), locale)}٪</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Result({ experiment }: { experiment: Experiment }) {
  const t = useT();
  const locale = useLocale();
  const result = experiment.result;
  if (!result) return null;
  const winner = experiment.variants.find((variant) => variant.key === result.winner);
  return (
    <div className="flex flex-col gap-1 text-sm" role="status">
      <p className="font-semibold">
        {winner
          ? t('experiment.result.winner', { text: winner.text })
          : t('experiment.result.none')}{' '}
        ({t(`experiment.reason.${result.reason}`)})
      </p>
      {result.comparisons.map((item) => (
        <p key={item.key}>
          {t('experiment.result.interval', {
            difference: number(percent(item.difference), locale),
            low: number(percent(item.ci_low), locale),
            high: number(percent(item.ci_high), locale),
            confidence: number(Math.round((1 - result.corrected_significance) * 1000) / 10, locale),
          })}
        </p>
      ))}
    </div>
  );
}

function Steps({ experiment, onDone }: { experiment: Experiment; onDone: () => void }) {
  const t = useT();
  const action = useAction();
  const step = experiment.status === 'draft' ? 'start' : 'stop';
  if (experiment.status === 'stopped') return null;
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="secondary"
        disabled={action.busy}
        onClick={() => void action.run(() => stepExperiment(experiment.id, step), onDone)}
      >
        {t(`experiment.${step}`)}
      </Button>
      <p role="status" aria-live="polite">
        {action.notice}
      </p>
    </div>
  );
}

export function ExperimentCard(props: {
  experiment: Experiment;
  canEdit: boolean;
  onDone: () => void;
}) {
  const t = useT();
  const { experiment } = props;
  const state = stateOf(experiment);
  return (
    <li className="flex flex-col gap-2 rounded-control border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold" dir="auto">
          {experiment.name} — {t(`experiment.target.${experiment.target}`)}
        </span>
        <span className="text-sm">{t(`experiment.state.${state}`)}</span>
      </div>
      {state === 'collecting' ? (
        <p className="text-sm">{t('experiment.notYet', { sample: experiment.min_sample })}</p>
      ) : null}
      <Counts experiment={experiment} />
      <Result experiment={experiment} />
      {props.canEdit ? <Steps experiment={experiment} onDone={props.onDone} /> : null}
    </li>
  );
}
