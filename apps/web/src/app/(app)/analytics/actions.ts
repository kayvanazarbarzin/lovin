'use server';
// BFF actions of the CSV export (T-331): queue an export, read its job and get the short-lived
// download link. The API checks permission, scope and ownership; these only check the shape and
// forward the session's token.
import {
  EXPORT_FILTER_KEYS,
  EXPORT_REPORTS,
  type ExportFilter,
  type ExportJob,
  type ExportReport,
  type ForecastExport,
} from '../../../features/analytics/export-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const FILTER_KEYS = new Set<string>(EXPORT_FILTER_KEYS);

const validFilter = (filter: ExportFilter) =>
  Object.entries(filter).every(
    ([key, value]) => FILTER_KEYS.has(key) && typeof value === 'string' && value.length <= 100,
  );

const OWNER_TYPES: readonly string[] = ['user', 'team', 'territory', 'group'];
const validForecast = (forecast: ForecastExport) =>
  ['month', 'quarter'].includes(forecast.kind) &&
  Number.isInteger(forecast.year) &&
  Number.isInteger(forecast.number) &&
  OWNER_TYPES.includes(forecast.by);

export async function requestExport(
  report: ExportReport,
  filter: ExportFilter,
  forecast?: ForecastExport,
): Promise<Outcome<ExportJob>> {
  if (!EXPORT_REPORTS.includes(report) || !validFilter(filter)) return invalid;
  if (forecast && !validForecast(forecast)) return invalid;
  return callApi('/reports/dashboard/exports', post({ ...filter, report, forecast }));
}

export async function exportStatus(id: string): Promise<Outcome<ExportJob>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/reports/dashboard/exports/${id}`);
}

export async function exportLink(
  id: string,
): Promise<Outcome<{ url: string; expires_at: string }>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/reports/dashboard/exports/${id}/url`, post());
}
