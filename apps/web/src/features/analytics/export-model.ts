// CSV export of a dashboard table or a drilldown (T-331): the reports the API builds, the job it
// answers with and the line each job state shows. The API checks permission, scope and ownership;
// the page only hides the button when /me lacks `analytics.data.export`.
import type { MessageKey } from '@lavin/i18n';
import { LOST_PROBLEMS } from '../../lib/problems.ts';
import { nextDayStart, type DashboardFilters } from './dashboard-model.ts';

export const EXPORT_REPORTS = [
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
export type ExportReport = (typeof EXPORT_REPORTS)[number];

export const REPORT_TITLES: Record<ExportReport, MessageKey> = {
  leads: 'analytics.leads.title',
  deals: 'analytics.deals.title',
  funnel: 'analytics.funnel',
  sources: 'analytics.sources',
  campaigns: 'analytics.campaigns',
  velocity: 'analytics.velocity',
  loss_reasons: 'analytics.winLoss',
  agents: 'analytics.agents',
  forecast: 'forecast.title',
  cohort: 'analytics.export.cohort',
};

/** The period and owner type of a forecast export (T-504). */
export interface ForecastExport {
  kind: 'month' | 'quarter';
  year: number;
  number: number;
  by: 'user' | 'team' | 'territory' | 'group';
}

export const EXPORT_FILTER_KEYS = [
  'from',
  'to',
  'channel',
  'campaign_id',
  'team_id',
  'status',
  'outcome',
  'owner_id',
  'territory_id',
] as const;
export type ExportFilter = Partial<Record<(typeof EXPORT_FILTER_KEYS)[number], string>>;

export interface ExportJob {
  id: string;
  report: ExportReport;
  status: 'queued' | 'running' | 'done' | 'failed' | 'expired';
  error: 'EXPORT_FORBIDDEN' | 'EXPORT_FAILED' | null;
  row_count: number | null;
  truncated: boolean;
  created_at: string;
  expires_at: string | null;
}

/** The export filter of a page: its filters and drilldown keys, `to` made exclusive as for the API. */
export function exportFilter(
  filters: DashboardFilters,
  extra: Record<string, string> = {},
): ExportFilter {
  const { to, ...rest } = filters;
  return { ...rest, ...(to ? { to: nextDayStart(to) } : {}), ...extra };
}

/** Whether the worker is done with the job (no more polling). */
export const finished = (job: ExportJob) => job.status !== 'queued' && job.status !== 'running';

const PENDING: Record<'queued' | 'running' | 'expired', MessageKey> = {
  queued: 'analytics.export.queued',
  running: 'analytics.export.running',
  expired: 'analytics.export.expired',
};

/** The status line of a job, with the row count where it has one. */
export function jobMessage(job: ExportJob): { key: MessageKey; count?: number } {
  const count = job.row_count ?? 0;
  if (job.status === 'done') {
    return { key: job.truncated ? 'analytics.export.truncated' : 'analytics.export.done', count };
  }
  if (job.status === 'failed') {
    const forbidden = job.error === 'EXPORT_FORBIDDEN';
    return { key: forbidden ? 'analytics.export.forbidden' : 'analytics.export.failed' };
  }
  return { key: PENDING[job.status] };
}

/** The line shown when the API refuses a call (by its status, never its text) or never answers. */
export function problemMessage({ status, code }: { status: number; code: string }): MessageKey {
  if (status === 403) return 'analytics.export.forbidden';
  if (status === 410) return 'analytics.export.expired';
  return LOST_PROBLEMS[code] ?? 'analytics.export.failed';
}
