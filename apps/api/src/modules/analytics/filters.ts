// Dashboard filters (T-330, PRD MKT-012): a period [from, to) — instants; the UI picks Jalali days
// and sends the start of the first and of the day after the last — by default the last 30 days,
// plus an optional channel, campaign and team. Lead figures count leads by their tenant-local day
// of creation, deal figures deals created in the period; overdue work is counted as of now.
import type { Queryable } from '@lavin/events';
import { z } from 'zod';

const DAY = 86_400_000;
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const filterFields = z.object({
  from: instant.optional(),
  to: instant.optional(),
  channel: z.string().trim().toLowerCase().min(1).max(100).optional(),
  campaign_id: z.guid().optional(),
  team_id: z.guid().optional(),
});

/** The period must end after it starts. */
export const periodValid = (value: { from?: Date | undefined; to?: Date | undefined }) =>
  !value.from || !value.to || value.to > value.from;
export const periodError = () => ({ message: 'to must be after from', path: ['to'] });

export const filterQuery = filterFields.refine(periodValid, periodError());

export interface Filters {
  from: Date;
  to: Date;
  channel: string | null;
  campaignId: string | null;
  teamId: string | null;
  timeZone: string;
}

export async function resolveFilters(
  db: Queryable,
  tenantId: string,
  query: z.infer<typeof filterQuery>,
): Promise<Filters> {
  const { rows } = await db.query<{ timezone: string }>(
    'SELECT timezone FROM orgs.tenant WHERE id = $1',
    [tenantId],
  );
  const to = query.to ?? new Date();
  return {
    from: query.from ?? new Date(to.getTime() - 30 * DAY),
    to,
    channel: query.channel ?? null,
    campaignId: query.campaign_id ?? null,
    teamId: query.team_id ?? null,
    timeZone: rows[0]?.timezone ?? 'Asia/Tehran',
  };
}

/** The filter echoed in every answer, so a drilldown link can carry it. */
export const filterView = (filters: Filters) => ({
  from: filters.from.toISOString(),
  to: filters.to.toISOString(),
  channel: filters.channel,
  campaign_id: filters.campaignId,
  team_id: filters.teamId,
});
