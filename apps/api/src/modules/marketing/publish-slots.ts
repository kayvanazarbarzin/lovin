// Best publication times (T-528, PRD §4 P1 «انتشار هوشمند»): the engagement rate (clicks ÷
// impressions) of a channel's publications in the caller's unit scope over the lookback window,
// per weekday and hour in the tenant's time zone. Slots with at least `min_samples` publications
// rank by rate; each is offered at its next free occurrence in the coming 14 days (free = no
// scheduled publication of that channel in the caller's scope starts in that hour). Without any
// ranked slot the tenant's default slots are offered with the reason `not_enough_data`.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { SmartPublish } from '@lavin/settings';

export const ANALYTICS = 'marketing.analytics.view';
export const SLOT_CHANNELS = ['bale', 'rubika', 'telegram', 'email'] as const;
export type SlotChannel = (typeof SLOT_CHANNELS)[number];

export interface SlotStat {
  weekday: number;
  hour: number;
  samples: number;
  impressions: number;
  clicks: number;
}

export interface Candidate {
  at: Date;
  weekday: number;
  hour: number;
  taken: boolean;
}

const unitScope = (access: Access, firstParameter: number, alias: string) =>
  scopeFilter(access, ANALYTICS, {
    columns: { tenant: `${alias}.tenant_id`, businessUnit: `${alias}.business_unit_id` },
    firstParameter,
  });

/** Publications with both impressions and clicks known, per local weekday and hour. */
export async function slotStats(
  db: Queryable,
  access: Access,
  input: { channel: SlotChannel; lookbackDays: number },
) {
  const scope = unitScope(access, 4, 'm');
  const { rows } = await db.query<
    { weekday: number; hour: number; samples: number } & Record<string, string>
  >(
    `WITH pubs AS (
       SELECT m.publication_id, min(m.published_at) AS published_at,
              max(m.value) FILTER (WHERE m.metric = 'impressions') AS impressions,
              max(m.value) FILTER (WHERE m.metric = 'clicks') AS clicks
         FROM mktg.content_metric m JOIN chnl.account a ON a.id = m.account_id
        WHERE m.tenant_id = $1 AND a.provider = $2
          AND m.published_at >= now() - make_interval(days => $3) AND ${scope.text}
        GROUP BY m.publication_id)
     SELECT extract(dow FROM p.published_at AT TIME ZONE t.timezone)::int AS weekday,
            extract(hour FROM p.published_at AT TIME ZONE t.timezone)::int AS hour,
            count(*)::int AS samples, sum(p.impressions)::text AS impressions,
            sum(p.clicks)::text AS clicks
       FROM pubs p JOIN orgs.tenant t ON t.id = $1
      WHERE p.impressions > 0 AND p.clicks IS NOT NULL
      GROUP BY 1, 2`,
    [access.tenantId, input.channel, input.lookbackDays, ...scope.values],
  );
  return rows.map((row) => ({
    ...{ weekday: row.weekday, hour: row.hour, samples: row.samples },
    impressions: Number(row.impressions),
    clicks: Number(row.clicks),
  }));
}

/** The next 14 days' local hours after `now`, with whether a publication already starts in each. */
export async function candidateHours(
  db: Queryable,
  access: Access,
  input: { channel: SlotChannel; now: Date },
) {
  const scope = unitScope(access, 4, 'p');
  const { rows } = await db.query<Candidate & { time_zone: string }>(
    `SELECT l AT TIME ZONE t.timezone AS at, extract(dow FROM l)::int AS weekday,
            extract(hour FROM l)::int AS hour, t.timezone AS time_zone,
            EXISTS (SELECT 1 FROM cntn.publication p
                      JOIN chnl.account a ON a.id = p.account_id
                      JOIN cntn.review r ON r.id = p.review_id
                     WHERE p.tenant_id = $1 AND a.provider = $2 AND p.status = 'scheduled'
                       AND greatest(p.publish_at, r.publish_at) >= l AT TIME ZONE t.timezone
                       AND greatest(p.publish_at, r.publish_at)
                           < (l + interval '1 hour') AT TIME ZONE t.timezone
                       AND ${scope.text}) AS taken
       FROM orgs.tenant t,
            generate_series(date_trunc('hour', $3::timestamptz AT TIME ZONE t.timezone)
                              + interval '1 hour',
                            $3::timestamptz AT TIME ZONE t.timezone + interval '14 days',
                            interval '1 hour') l
      WHERE t.id = $1 ORDER BY l`,
    [access.tenantId, input.channel, input.now, ...scope.values],
  );
  return rows;
}

export interface SlotPick {
  at: string;
  weekday: number;
  hour: number;
  rate: number | null;
  samples: number;
  clicks: number;
  impressions: number;
}

const rate = (stat: SlotStat) => stat.clicks / stat.impressions;

/** Slots with enough samples, best rate first (more samples, then earlier slot, break ties). */
export const rankSlots = (stats: SlotStat[], minSamples: number) =>
  stats
    .filter((stat) => stat.samples >= minSamples)
    .sort(
      (a, b) =>
        rate(b) - rate(a) || b.samples - a.samples || a.weekday - b.weekday || a.hour - b.hour,
    );

/** The first free occurrence of each slot, in the slots' order, up to `count`. */
export function pickSlots(
  slots: (Pick<SlotStat, 'weekday' | 'hour'> & Partial<SlotStat>)[],
  candidates: Candidate[],
  count: number,
): SlotPick[] {
  const picks: SlotPick[] = [];
  for (const slot of slots) {
    if (picks.length === count) break;
    const free = candidates.find(
      (hour) => !hour.taken && hour.weekday === slot.weekday && hour.hour === slot.hour,
    );
    if (!free) continue;
    const known = slot.impressions !== undefined && slot.clicks !== undefined;
    picks.push({
      ...{ at: free.at.toISOString(), weekday: slot.weekday, hour: slot.hour },
      rate: known
        ? Math.round(((slot.clicks ?? 0) / (slot.impressions ?? 1)) * 10_000) / 10_000
        : null,
      ...{
        samples: slot.samples ?? 0,
        clicks: slot.clicks ?? 0,
        impressions: slot.impressions ?? 0,
      },
    });
  }
  return picks;
}

/** Data-backed picks, else the defaults with the reason. */
export function suggestSlots(
  input: { stats: SlotStat[]; candidates: Candidate[]; count: number },
  rule: Pick<SmartPublish, 'min_samples' | 'default_slots'>,
) {
  const ranked = rankSlots(input.stats, rule.min_samples);
  const picks = pickSlots(ranked, input.candidates, input.count);
  if (picks.length > 0) return { source: 'data' as const, reason: null, items: picks };
  const defaults = pickSlots(rule.default_slots, input.candidates, input.count);
  return { source: 'default' as const, reason: 'not_enough_data' as const, items: defaults };
}
