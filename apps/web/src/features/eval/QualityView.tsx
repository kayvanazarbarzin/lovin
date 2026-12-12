'use client';
// AI quality dashboard (T-524, T-525, PRD EVL-008): each cohort's recent score against its baseline
// (drift), quality per channel / team / model / prompt version, and model tokens per day. The API
// decides what the caller may see; a section it refuses is left out by the page.
import { formatDate, formatNumber, type MessageKey } from '@lavin/i18n';
import type { ReactNode } from 'react';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  channelKey,
  dayDate,
  driftStatus,
  percent,
  type Cohort,
  type Drift,
  type Usage,
} from './quality-model.ts';

function Table(props: { caption: MessageKey; headers: MessageKey[]; children: ReactNode }) {
  const t = useT();
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t(props.caption)}</caption>
      <thead>
        <tr>
          {props.headers.map((key) => (
            <th key={key} scope="col" className="text-start">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{props.children}</tbody>
    </table>
  );
}

function Channel({ channel }: { channel: string | null }) {
  const t = useT();
  const key = channelKey(channel);
  return key ? t(key) : <bdi>{channel}</bdi>;
}

function useNumber() {
  const locale = useLocale();
  return (value: number | null) => (value === null ? '—' : formatNumber(value, locale));
}

const DRIFT_HEADERS: MessageKey[] = [
  'eval.quality.channel',
  'eval.quality.purpose',
  'eval.quality.recent',
  'eval.quality.baseline',
  'eval.quality.drop',
  'eval.quality.status',
];

function DriftTable({ drift }: { drift: Drift }) {
  const t = useT();
  const number = useNumber();
  if (drift.items.length === 0) return <p>{t('eval.quality.noData')}</p>;
  return (
    <Table caption="eval.quality.drift" headers={DRIFT_HEADERS}>
      {drift.items.map((row) => (
        <tr key={`${row.channel}/${row.purpose}`} className="border-t border-line">
          <td>
            <Channel channel={row.channel} />
          </td>
          <td>
            <bdi>{row.purpose ?? '—'}</bdi>
          </td>
          <td>
            {t('eval.quality.mean', {
              score: number(percent(row.current_mean)),
              count: row.current_samples,
            })}
          </td>
          <td>
            {t('eval.quality.mean', {
              score: number(percent(row.baseline_mean)),
              count: row.baseline_samples,
            })}
          </td>
          <td>{number(percent(row.drop))}</td>
          <td>{t(driftStatus(row))}</td>
        </tr>
      ))}
    </Table>
  );
}

const COHORT_HEADERS: MessageKey[] = [
  'eval.quality.channel',
  'eval.quality.purpose',
  'eval.quality.team',
  'eval.quality.model',
  'eval.quality.promptVersion',
  'eval.quality.samples',
  'eval.quality.passed',
  'eval.quality.score',
];

function CohortTable({ cohorts }: { cohorts: Cohort[] }) {
  const t = useT();
  const number = useNumber();
  if (cohorts.length === 0) return <p>{t('eval.quality.noData')}</p>;
  return (
    <Table caption="eval.quality.cohorts" headers={COHORT_HEADERS}>
      {cohorts.map((row, index) => (
        <tr key={index} className="border-t border-line">
          <td>
            <Channel channel={row.channel} />
          </td>
          <td>
            <bdi>{row.purpose ?? '—'}</bdi>
          </td>
          <td>{row.team_name ?? '—'}</td>
          <td>
            <bdi>{row.model_version}</bdi>
          </td>
          <td>{number(row.prompt_version)}</td>
          <td>{number(row.samples)}</td>
          <td>{number(row.passed)}</td>
          <td>{number(percent(row.mean_score))}</td>
        </tr>
      ))}
    </Table>
  );
}

const USAGE_HEADERS: MessageKey[] = [
  'eval.quality.day',
  'eval.quality.purpose',
  'eval.quality.channel',
  'eval.quality.team',
  'eval.quality.calls',
  'eval.quality.inputTokens',
  'eval.quality.outputTokens',
];

function UsageTable({ usage }: { usage: Usage[] }) {
  const t = useT();
  const locale = useLocale();
  const number = useNumber();
  if (usage.length === 0) return <p>{t('eval.quality.noData')}</p>;
  return (
    <Table caption="eval.quality.tokens" headers={USAGE_HEADERS}>
      {usage.map((row, index) => (
        <tr key={index} className="border-t border-line">
          <td>{formatDate(dayDate(row.day), { locale })}</td>
          <td>
            <bdi>{row.purpose ?? '—'}</bdi>
          </td>
          <td>
            <Channel channel={row.channel} />
          </td>
          <td>{row.team_name ?? '—'}</td>
          <td>{number(row.calls)}</td>
          <td>{number(row.input_tokens)}</td>
          <td>{number(row.output_tokens)}</td>
        </tr>
      ))}
    </Table>
  );
}

function Section(props: { id: string; title: MessageKey; children: ReactNode }) {
  const t = useT();
  return (
    <section aria-labelledby={props.id} className="flex flex-col gap-2">
      <h2 id={props.id} className="text-lg font-semibold">
        {t(props.title)}
      </h2>
      {props.children}
    </section>
  );
}

export function QualityView(props: { drift: Drift; cohorts: Cohort[]; usage: Usage[] | null }) {
  const t = useT();
  const { drift } = props;
  return (
    <>
      <Section id="drift" title="eval.quality.drift">
        <p className="text-sm">
          {t('eval.quality.driftRule', {
            threshold: percent(drift.threshold) ?? 0,
            window: drift.window_days,
            baseline: drift.baseline_days,
            min: drift.min_samples,
          })}
        </p>
        <DriftTable drift={drift} />
      </Section>
      <Section id="cohorts" title="eval.quality.cohorts">
        <CohortTable cohorts={props.cohorts} />
      </Section>
      {props.usage && (
        <Section id="tokens" title="eval.quality.tokens">
          <UsageTable usage={props.usage} />
        </Section>
      )}
    </>
  );
}
