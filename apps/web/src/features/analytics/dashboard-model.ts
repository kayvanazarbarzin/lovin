// Dashboard filters in the URL and the shapes of `GET /reports/dashboard[/leads|/deals]` (T-330).
// The URL carries `from` and `to` as the UTC instants of the first and the last chosen day (what
// the Jalali pickers submit); the API gets `to` as the start of the day after the last one, since
// its period ends exclusively.
import { fromJalali, jalaliOf, TEHRAN, type Locale } from '@lavin/i18n';
import type { AttributionModel } from '../marketing/attribution-model.ts';

export interface DashboardFilters {
  from?: string;
  to?: string;
  channel?: string;
  campaign_id?: string;
  team_id?: string;
}

type SearchParams = Record<string, string | string[] | undefined>;
const FILTER_KEYS = ['from', 'to', 'channel', 'campaign_id', 'team_id'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const ALL = 'all';

const single = (value: string | string[] | undefined) =>
  typeof value === 'string' && value.trim() && value !== ALL ? value.trim() : undefined;

const instant = (value: string | undefined) =>
  value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : undefined;

const uuid = (value: string | undefined) => (value && UUID.test(value) ? value : undefined);

/** The valid filters of the page URL; anything else is ignored. */
export function readFilters(params: SearchParams): DashboardFilters {
  const values = {
    from: instant(single(params['from'])),
    to: instant(single(params['to'])),
    channel: single(params['channel'])?.slice(0, 100),
    campaign_id: uuid(single(params['campaign_id'])),
    team_id: uuid(single(params['team_id'])),
  };
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as DashboardFilters;
}

/** The start of the day after the one `value` falls on, in `timeZone`. */
export function nextDayStart(value: string, timeZone = TEHRAN): string {
  const { year, month, day } = jalaliOf(new Date(value), timeZone);
  const start = fromJalali({ year, month, day }, timeZone);
  const later = jalaliOf(new Date(start.getTime() + 36 * 3_600_000), timeZone);
  return fromJalali(
    { year: later.year, month: later.month, day: later.day },
    timeZone,
  ).toISOString();
}

/** The API query of the filters (plus drilldown keys), `to` made exclusive. */
export function apiQuery(filters: DashboardFilters, extra: Record<string, string> = {}) {
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value) query.set(key, key === 'to' ? nextDayStart(value) : value);
  }
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return query.toString();
}

/** A page URL that keeps the filters (for drilldown links and the way back). */
export function pageHref(
  path: string,
  filters: DashboardFilters,
  extra: Record<string, string> = {},
) {
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) if (filters[key]) query.set(key, filters[key]);
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** The last day the API period covers (its end is exclusive). */
export const lastDay = (to: string) => new Date(Date.parse(to) - 1).toISOString();

export function formatRate(rate: number | null, locale: Locale): string {
  if (rate === null) return '—';
  return new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(rate);
}

export interface LeadSum {
  leads: number;
  converted: number;
}

export interface DashboardData {
  filters: { from: string; to: string; channel: string | null; campaign_id: string | null };
  kpis: {
    leads: number;
    converted: number;
    conversion_rate: number | null;
    open_deals: number;
    won_deals: number;
    lost_deals: number;
    win_rate: number | null;
    won_amount?: number;
    overdue_tasks: number;
  };
  funnel: { status: string; leads: number }[];
  sources: (LeadSum & { channel: string })[];
  campaigns: (LeadSum & { campaign_id: string; name: string | null })[];
  /** T-507: only with the attribution flag and money rights. */
  campaign_revenue?: {
    model: AttributionModel;
    refreshed_at: string | null;
    items: { campaign_id: string; name: string | null; deals: number; revenue: number }[];
  };
  stage_velocity: {
    pipeline_key: string;
    stage: string;
    name: string;
    stays: number;
    average_days: number;
  }[];
  win_loss: {
    won: number;
    lost: number;
    win_rate: number | null;
    reasons?: { reason: string | null; deals: number }[];
  };
  agents: (LeadSum & {
    user_id: string;
    name: string | null;
    open_deals: number;
    won_deals: number;
    overdue_tasks: number;
  })[];
  options: {
    channels: string[];
    campaigns: { id: string; name: string }[];
    teams: { id: string; name: string }[];
  };
}

export interface LeadItem {
  id: string;
  status: string;
  channel: string;
  created_at: string;
  owner_id: string | null;
  full_name?: string;
  phone?: string;
  email?: string;
  company_name?: string;
}

export interface DealItem {
  id: string;
  title: string | null;
  stage_id: string;
  outcome: 'open' | 'won' | 'lost';
  created_at: string;
  amount?: number | null;
  lost_reason?: string;
}

export interface Drilldown<Item> {
  items: Item[];
  truncated: boolean;
}
