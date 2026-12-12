// The sales forecast page (T-504): the shapes the API returns, the page's selection read from the
// address (period, owner type and the owner whose deals are open) and the texts of its figures.
import { jalaliOf, type Locale } from '@lavin/i18n';
import {
  OWNER_TYPES,
  typedNumber,
  validPeriod,
  type OwnerType,
  type Period,
} from './quota-model.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface ForecastRow {
  owner_type: OwnerType;
  owner_id: string;
  owner_name: string | null;
  quota: { id: string; target_amount: number; currency: string } | null;
  deals: number;
  closed_won: number | null;
  weighted: number | null;
  commit: number | null;
  best_case: number | null;
  pipeline: number | null;
  attainment: number | null;
}

export interface ForecastReport {
  period: Period & { starts_at: string; ends_at: string };
  by: OwnerType;
  items: ForecastRow[];
}

export interface ForecastDeal {
  id: string;
  title: string;
  status: 'open' | 'won';
  category: 'commit' | 'best_case' | 'pipeline' | null;
  expected_close: string | null;
  probability: number;
  amount: number | null;
  weighted: number | null;
}

export interface TrendPoint {
  week_start: string;
  target_amount: number;
  currency: string;
  closed_won: number;
  weighted: number;
  commit: number;
}

export interface ForecastSelection extends Period {
  by: OwnerType;
  owner: string | null;
}

type Params = Partial<Record<'kind' | 'year' | 'number' | 'by' | 'owner', string>>;

/** The selection in the address, each missing or invalid part replaced by the current period. */
export function selectionOf(params: Params, now = new Date()): ForecastSelection {
  const today = jalaliOf(now);
  const kind: Period['kind'] = params.kind === 'quarter' ? 'quarter' : 'month';
  const current = kind === 'month' ? today.month : Math.ceil(today.month / 3);
  const typed = { kind, year: typedNumber(params.year ?? ''), number: Number(params.number) };
  const period = validPeriod(typed) ? typed : { kind, year: today.year, number: current };
  const by = OWNER_TYPES.find((type) => type === params.by) ?? 'user';
  const owner = params.owner && UUID.test(params.owner) ? params.owner : null;
  return { ...period, by, owner };
}

/** The page address of a selection; `owner` opens that owner's deals and trend. */
export function forecastHref(selection: ForecastSelection, owner: string | null = null) {
  const query = new URLSearchParams({
    kind: selection.kind,
    year: String(selection.year),
    number: String(selection.number),
    by: selection.by,
  });
  if (owner) query.set('owner', owner);
  return `/analytics/forecast?${query.toString()}`;
}

/** An amount with digit grouping; null (hidden by a field policy) is a dash. */
export function figureText(value: number | null, locale: Locale) {
  if (value === null) return '—';
  return new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', {
    maximumFractionDigits: 2,
  }).format(value);
}

export function percentText(value: number | null, locale: Locale) {
  if (value === null) return '—';
  return new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(value / 100);
}
