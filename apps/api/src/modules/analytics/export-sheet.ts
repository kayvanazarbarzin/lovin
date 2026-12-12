// Shared shapes of an export (T-331): which report, the stored query (the period made concrete at
// request time) and the sheet the worker turns into CSV.
import type { Access } from '@lavin/authz';
import { isMessageKey, type Translate } from '@lavin/i18n';
import type { Pool } from 'pg';
import type { ForecastQuery } from '../sales/index.ts';
import type { Outcome } from './deal-sections.ts';
import type { Filters } from './filters.ts';

export const REPORTS = [
  'leads',
  'deals',
  'funnel',
  'sources',
  'campaigns',
  'velocity',
  'loss_reasons',
  'agents',
  'forecast',
  'cohort',
] as const;
export type Report = (typeof REPORTS)[number];

/** Rows of an export at most; more → `truncated`. */
export const EXPORT_MAX_ROWS = 100_000;
/** A value the caller may not see. */
export const MASKED = '***';

export interface ExportQuery {
  from: string;
  to: string;
  channel: string | null;
  campaign_id: string | null;
  team_id: string | null;
  status: string | null;
  outcome: Outcome | null;
  owner_id: string | null;
  /** The forecast period and owner type (T-504); only on a forecast export. */
  forecast?: ForecastQuery | null;
  /** Cohort exports only (T-507). */
  territory_id?: string | null;
}

export interface Sheet {
  header: string[];
  rows: string[][];
  truncated: boolean;
}

export interface SheetContext {
  pool: Pool;
  access: Access;
  filters: Filters;
  query: ExportQuery;
  t: Translate;
}

export function statusText(t: Translate, status: string) {
  const key = `analytics.status.${status}`;
  return isMessageKey(key) ? t(key) : status;
}

export const channelText = (t: Translate, channel: string) =>
  channel === 'unknown' ? t('analytics.unknownChannel') : channel;
