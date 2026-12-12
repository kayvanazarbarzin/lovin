// The sales forecast of one quota period (T-504, owner decisions 2026-12-12), as plain functions
// over loaded deals. A won deal counts in the period it was won in. An open deal counts in the
// period of its expected close date, or in the current period when it has none; its forecast
// category (none = pipeline) puts its amount under commit, best case or pipeline, and `omitted`
// leaves it out. Weighted = Σ amount × stage probability of the counted open deals. Each category
// sums its own deals only (best case does not include commit). Lost deals never count.
import type { Period } from './quota-period.ts';
import { periodBounds } from './quota-period.ts';

export type Category = 'commit' | 'best_case' | 'pipeline' | 'omitted';

export interface ForecastDeal {
  recordId: string;
  title: string;
  ownerId: string | null;
  teamId: string | null;
  amount: number;
  probability: number;
  status: 'open' | 'won';
  category: Category;
  closesOn: string | null;
  wonAt: Date | null;
  /** Ids of the owners (of the asked owner type) the deal counts for. */
  owners: string[];
}

export interface Figures {
  closed_won: number;
  weighted: number;
  commit: number;
  best_case: number;
  pipeline: number;
}

export interface Window {
  startsAt: Date;
  endsAt: Date;
  /** First and first-after local days of the period, and today, as YYYY-MM-DD. */
  firstDay: string;
  afterDay: string;
  today: string;
}

/** The local calendar day of an instant, as YYYY-MM-DD. */
export function localDay(instant: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

export function periodWindow(period: Period, timeZone: string, now: Date): Window {
  const { startsAt, endsAt } = periodBounds(period, timeZone);
  return {
    startsAt,
    endsAt,
    firstDay: localDay(startsAt, timeZone),
    afterDay: localDay(endsAt, timeZone),
    today: localDay(now, timeZone),
  };
}

export function counts(deal: ForecastDeal, window: Window) {
  if (deal.status === 'won') {
    const at = deal.wonAt?.getTime() ?? Number.NaN;
    return at >= window.startsAt.getTime() && at < window.endsAt.getTime();
  }
  const day = deal.closesOn ?? window.today;
  return deal.category !== 'omitted' && day >= window.firstDay && day < window.afterDay;
}

const cents = (value: number) => Math.round(value * 100) / 100;

export function figuresOf(deals: ForecastDeal[]): Figures {
  const sum = { closed_won: 0, weighted: 0, commit: 0, best_case: 0, pipeline: 0 };
  for (const deal of deals) {
    if (deal.status === 'won') {
      sum.closed_won += deal.amount;
      continue;
    }
    sum.weighted += (deal.amount * deal.probability) / 100;
    if (deal.category !== 'omitted') sum[deal.category] += deal.amount;
  }
  return {
    closed_won: cents(sum.closed_won),
    weighted: cents(sum.weighted),
    commit: cents(sum.commit),
    best_case: cents(sum.best_case),
    pipeline: cents(sum.pipeline),
  };
}

/** Closed-won as a percentage of the target, to one decimal. */
export const attainment = (closedWon: number, target: number) =>
  Math.round((closedWon / target) * 1000) / 10;

/** The counted deals of each owner. */
export function dealsByOwner(deals: ForecastDeal[], window: Window) {
  const byOwner = new Map<string, ForecastDeal[]>();
  for (const deal of deals.filter((item) => counts(item, window)))
    for (const owner of deal.owners) byOwner.set(owner, [...(byOwner.get(owner) ?? []), deal]);
  return byOwner;
}
