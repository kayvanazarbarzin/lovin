// Performance of a draft's published targets on its page (T-604, API from T-327): the shapes
// `GET /marketing/content-metrics` returns and the words for each metric's source or the reason
// it is unknown. An unknown metric is never shown as 0.
import type { MessageKey } from '@lavin/i18n';

export const METRIC_KEYS = ['impressions', 'clicks', 'leads', 'conversions'] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

export type ContentMetric =
  | {
      status: 'known';
      value: number;
      source: 'channel_api' | 'short_link' | 'crm';
      fetched_at: string;
    }
  | { status: 'unknown'; reason: string; checked_at: string };

export interface ContentTargetMetrics {
  publication_id: string;
  draft_id: string;
  account_id: string;
  chat_id: string;
  published_at: string;
  metrics: Record<MetricKey, ContentMetric>;
}

const REASONS: Readonly<Record<string, MessageKey>> = {
  channel_statistics_unavailable: 'contentMetrics.reason.channel_statistics_unavailable',
  no_short_link: 'contentMetrics.reason.no_short_link',
  no_campaign: 'contentMetrics.reason.no_campaign',
};

/** Why a metric is unknown, in words; a reason this page does not know gets a general text. */
export const reasonKey = (reason: string): MessageKey =>
  REASONS[reason] ?? 'contentMetrics.reason.other';

export const sourceKey = (
  source: Extract<ContentMetric, { status: 'known' }>['source'],
): MessageKey => `contentMetrics.source.${source}`;

/** When the worker last read the metric, known or not. */
export const readAt = (metric: ContentMetric) =>
  metric.status === 'known' ? metric.fetched_at : metric.checked_at;
