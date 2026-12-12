// `GET /marketing/publish-slots?channel=&count=` (T-528, `marketing.analytics.view`, behind
// `feature.content.smart_publish`): the best free publication times of a channel for the scheduler,
// with the evidence behind each (rate, publications, clicks, impressions) or the tenant's default
// slots and the reason `not_enough_data`. Only metrics and schedules in the caller's unit scope count.
import type { Access } from '@lavin/authz';
import { readSmartPublish } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { MarketingOptions } from './options.ts';
import {
  ANALYTICS,
  candidateHours,
  slotStats,
  SLOT_CHANNELS,
  suggestSlots,
} from './publish-slots.ts';

export const SMART_PUBLISH_FEATURE = 'feature.content.smart_publish';

const slotView = z.object({
  at: z.iso.datetime(),
  weekday: z.int(),
  hour: z.int(),
  rate: z.number().nullable(),
  samples: z.int(),
  clicks: z.int(),
  impressions: z.int(),
});
const slotsView = z.object({
  channel: z.enum(SLOT_CHANNELS),
  time_zone: z.string(),
  source: z.enum(['data', 'default']),
  reason: z.enum(['not_enough_data']).nullable(),
  lookback_days: z.int(),
  min_samples: z.int(),
  items: z.array(slotView),
});

export function publishSlotRoutes(options: MarketingOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags: ['marketing'],
      querystring: z.object({
        channel: z.enum(SLOT_CHANNELS),
        count: z.coerce.number().int().min(1).max(5).default(3),
      }),
      response: { 200: slotsView },
    };
    const config = { permission: ANALYTICS, feature: SMART_PUBLISH_FEATURE } as const;
    app.get('/marketing/publish-slots', { config, schema }, async (request) => {
      const access = request.access as Access;
      const { channel, count } = request.query;
      const rule = await readSmartPublish(options.pool, access.tenantId);
      const lookbackDays = rule.lookback_days;
      const stats = await slotStats(options.pool, access, { channel, lookbackDays });
      const candidates = await candidateHours(options.pool, access, { channel, now: new Date() });
      const picked = suggestSlots({ stats, candidates, count }, rule);
      return {
        ...{ channel, time_zone: candidates[0]?.time_zone ?? 'UTC', ...picked },
        ...{ lookback_days: lookbackDays, min_samples: rule.min_samples },
      };
    });
  };
}
