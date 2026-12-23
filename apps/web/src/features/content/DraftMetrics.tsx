'use client';
// Performance of a draft's published targets (T-604, PRD CNT-013, API from T-327), shown to holders
// of `marketing.analytics.view`: per target its impressions, clicks, leads and conversions as the
// worker last read them. A known number names its source and time; an unknown one says why.
import { formatDate, formatNumber } from '@lavin/i18n';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  METRIC_KEYS,
  readAt,
  reasonKey,
  sourceKey,
  type ContentMetric,
  type ContentTargetMetrics,
} from './content-metric-model.ts';
import { providerKey, type Publication, type PublishAccount } from './publication-model.ts';

const cell = 'p-2 text-start align-top';

function MetricCell(props: { metric: ContentMetric }) {
  const t = useT();
  const locale = useLocale();
  const { metric } = props;
  const time = formatDate(new Date(readAt(metric)), { locale, withTime: true });
  const note =
    metric.status === 'known'
      ? t('contentMetrics.readFrom', { source: t(sourceKey(metric.source)), time })
      : t(reasonKey(metric.reason));
  return (
    <td className={cell}>
      <span className="font-medium">
        {metric.status === 'known'
          ? formatNumber(metric.value, locale)
          : t('contentMetrics.unknown')}
      </span>
      <span className="block text-xs text-muted">{note}</span>
    </td>
  );
}

/** The channel as the publication section names it: account name, else the channel kind. */
function useTargetName(publications: Publication[], accounts: PublishAccount[]) {
  const t = useT();
  const names = new Map(accounts.map((account) => [account.id, account.display_name]));
  const providers = new Map(publications.map((item) => [item.id, item.provider]));
  return (item: ContentTargetMetrics) => {
    const provider = providers.get(item.publication_id);
    return (
      names.get(item.account_id) ??
      (provider ? t(providerKey(provider)) : t('publication.provider.other'))
    );
  };
}

function TargetRow(props: { item: ContentTargetMetrics; name: string }) {
  const locale = useLocale();
  const { item } = props;
  return (
    <tr className="border-b border-line">
      <td className={cell}>
        <bdi>{props.name}</bdi> · <bdi dir="ltr">{item.chat_id}</bdi>
      </td>
      <td className={cell}>
        {formatDate(new Date(item.published_at), { locale, withTime: true })}
      </td>
      {METRIC_KEYS.map((key) => (
        <MetricCell key={key} metric={item.metrics[key]} />
      ))}
    </tr>
  );
}

export function DraftMetrics(props: {
  items: ContentTargetMetrics[];
  publications: Publication[];
  accounts: PublishAccount[];
}) {
  const t = useT();
  const nameOf = useTargetName(props.publications, props.accounts);
  return (
    <section aria-labelledby="draft-metrics" className="flex flex-col gap-3">
      <h2 id="draft-metrics" className="text-lg font-semibold">
        {t('contentMetrics.title')}
      </h2>
      <p className="text-sm text-muted">{t('contentMetrics.refresh')}</p>
      {props.items.length === 0 ? (
        <p className="text-sm text-muted">{t('contentMetrics.empty')}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line">
              <th className={cell}>{t('contentMetrics.target')}</th>
              <th className={cell}>{t('contentMetrics.publishedAt')}</th>
              {METRIC_KEYS.map((key) => (
                <th key={key} className={cell}>
                  {t(`contentMetrics.metric.${key}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.items.map((item) => (
              <TargetRow key={item.publication_id} item={item} name={nameOf(item)} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
