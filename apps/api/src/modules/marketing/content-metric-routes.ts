// `GET /marketing/content-metrics?draft_id=` (T-327, `marketing.analytics.view`): the performance
// of each published target of a content draft in the caller's unit scope, as the worker last
// collected it. Every metric is either a value with its source and fetch time, or unknown with the
// reason (the response schema allows nothing else). Targets out of scope are left out.
import { scopeFilter, type Access } from '@lavin/authz';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { METRICS, type Metric } from './content-metrics.ts';
import type { MarketingOptions } from './options.ts';

const ANALYTICS = 'marketing.analytics.view';
const iso = z.iso.datetime();
const known = z.object({
  status: z.literal('known'),
  value: z.int().min(0),
  source: z.enum(['channel_api', 'short_link', 'crm']),
  fetched_at: iso,
});
const unknown = z.object({ status: z.literal('unknown'), reason: z.string(), checked_at: iso });
const metricView = z.discriminatedUnion('status', [known, unknown]);
const targetView = z.object({
  publication_id: z.guid(),
  draft_id: z.guid(),
  account_id: z.guid(),
  chat_id: z.string(),
  published_at: iso,
  metrics: z.object({
    impressions: metricView,
    clicks: metricView,
    leads: metricView,
    conversions: metricView,
  }),
});

interface MetricRow {
  publication_id: string;
  draft_id: string;
  account_id: string;
  chat_id: string;
  published_at: Date;
  metric: Metric;
  value: string | null;
  source: z.infer<typeof known>['source'] | null;
  reason: string | null;
  fetched_at: Date;
}

const toMetric = (row: MetricRow): z.infer<typeof metricView> =>
  row.value !== null && row.source !== null
    ? {
        status: 'known',
        value: Number(row.value),
        source: row.source,
        fetched_at: row.fetched_at.toISOString(),
      }
    : {
        status: 'unknown',
        reason: row.reason ?? 'not_collected',
        checked_at: row.fetched_at.toISOString(),
      };

/** Rows of one target (all four metrics are stored together) → its view. */
function toTargets(rows: MetricRow[]) {
  const targets = new Map<string, z.infer<typeof targetView>>();
  for (const row of rows) {
    const target = targets.get(row.publication_id) ?? {
      publication_id: row.publication_id,
      draft_id: row.draft_id,
      account_id: row.account_id,
      chat_id: row.chat_id,
      published_at: row.published_at.toISOString(),
      metrics: {} as z.infer<typeof targetView>['metrics'],
    };
    target.metrics[row.metric] = toMetric(row);
    targets.set(row.publication_id, target);
  }
  return [...targets.values()].filter((target) =>
    METRICS.every((metric) => target.metrics[metric]),
  );
}

export function contentMetricRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags: ['marketing'],
      querystring: z.object({ draft_id: z.guid() }),
      response: { 200: z.object({ items: z.array(targetView) }) },
    };
    const config = { permission: ANALYTICS } as const;
    app.get('/marketing/content-metrics', { config, schema }, async (request) => {
      const scope = scopeFilter(request.access as Access, ANALYTICS, {
        columns: { tenant: 'm.tenant_id', businessUnit: 'm.business_unit_id' },
        firstParameter: 2,
      });
      const { rows } = await options.pool.query<MetricRow>(
        `SELECT m.publication_id, m.draft_id, m.account_id, m.chat_id, m.published_at, m.metric,
                m.value, m.source, m.reason, m.fetched_at
           FROM mktg.content_metric m
          WHERE m.draft_id = $1 AND ${scope.text}
          ORDER BY m.published_at, m.publication_id`,
        [request.query.draft_id, ...scope.values],
      );
      return { items: toTargets(rows) };
    });
  };
}
