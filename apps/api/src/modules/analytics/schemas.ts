// Response shapes of the dashboard and its drilldowns (T-330). Money appears only where the caller
// may see it (optional fields); drilldown leads carry personal data only with the grant.
import { z } from 'zod';
import { ATTRIBUTION_MODELS } from '../marketing/index.ts';

const rate = z.number().nullable();
const leadSum = { leads: z.int(), converted: z.int() };

export const dashboardView = z.object({
  filters: z.object({
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    channel: z.string().nullable(),
    campaign_id: z.guid().nullable(),
    team_id: z.guid().nullable(),
  }),
  kpis: z.object({
    leads: z.int(),
    converted: z.int(),
    conversion_rate: rate,
    open_deals: z.int(),
    won_deals: z.int(),
    lost_deals: z.int(),
    win_rate: rate,
    won_amount: z.number().optional(),
    overdue_tasks: z.int(),
  }),
  funnel: z.array(z.object({ status: z.string(), leads: z.int() })),
  sources: z.array(z.object({ channel: z.string(), ...leadSum })),
  campaigns: z.array(
    z.object({ campaign_id: z.string(), name: z.string().nullable(), ...leadSum }),
  ),
  campaign_revenue: z
    .object({
      model: z.enum(ATTRIBUTION_MODELS),
      refreshed_at: z.iso.datetime().nullable(),
      items: z.array(
        z.object({
          campaign_id: z.guid(),
          name: z.string().nullable(),
          deals: z.number(),
          revenue: z.number(),
        }),
      ),
    })
    .optional(),
  stage_velocity: z.array(
    z.object({
      pipeline_key: z.string(),
      stage: z.string(),
      name: z.string(),
      stays: z.int(),
      average_days: z.number(),
    }),
  ),
  win_loss: z.object({
    won: z.int(),
    lost: z.int(),
    win_rate: rate,
    reasons: z.array(z.object({ reason: z.string().nullable(), deals: z.int() })).optional(),
  }),
  agents: z.array(
    z.object({
      user_id: z.guid(),
      name: z.string().nullable(),
      ...leadSum,
      open_deals: z.int(),
      won_deals: z.int(),
      overdue_tasks: z.int(),
    }),
  ),
  options: z.object({
    channels: z.array(z.string()),
    campaigns: z.array(z.object({ id: z.guid(), name: z.string() })),
    teams: z.array(z.object({ id: z.guid(), name: z.string() })),
  }),
});

export const leadItem = z.object({
  id: z.guid(),
  status: z.string(),
  source: z.string().nullable(),
  channel: z.string(),
  campaign_id: z.string().nullable(),
  team_id: z.guid().nullable(),
  owner_id: z.guid().nullable(),
  created_at: z.iso.datetime(),
  full_name: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  company_name: z.string().optional(),
});

export const dealItem = z.object({
  id: z.guid(),
  title: z.string().nullable(),
  pipeline_key: z.string(),
  stage_id: z.string(),
  outcome: z.enum(['open', 'won', 'lost']),
  team_id: z.guid().nullable(),
  owner_id: z.guid().nullable(),
  created_at: z.iso.datetime(),
  amount: z.number().nullable().optional(),
  lost_reason: z.string().optional(),
});

export const listOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), truncated: z.boolean() });
