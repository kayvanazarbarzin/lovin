// Dashboard table exports (T-331): the same figures the dashboard shows the caller (same scope,
// filters and field policies), one table per file; and the dispatcher from report to sheet.
import { forecastSheet } from '../sales/index.ts';
import { cohortSheet } from './cohort-sheet.ts';
import { dashboard } from './dashboard.ts';
import { dealSheet, leadSheet } from './export-records.ts';
import {
  channelText,
  statusText,
  type Report,
  type Sheet,
  type SheetContext,
} from './export-sheet.ts';

type Data = Awaited<ReturnType<typeof dashboard>>;
type Table = (data: Data, context: SheetContext) => { header: string[]; rows: string[][] };
const text = (value: number) => String(value);

const TABLES: Record<Exclude<Report, 'leads' | 'deals' | 'forecast' | 'cohort'>, Table> = {
  funnel: (data, { t }) => ({
    header: [t('analytics.col.status'), t('analytics.kpi.leads')],
    rows: data.funnel.map((row) => [statusText(t, row.status), text(row.leads)]),
  }),
  sources: (data, { t }) => ({
    header: [t('analytics.channel'), t('analytics.kpi.leads'), t('analytics.kpi.converted')],
    rows: data.sources.map((row) => [
      channelText(t, row.channel),
      text(row.leads),
      text(row.converted),
    ]),
  }),
  campaigns: (data, { t }) => ({
    header: [t('analytics.campaign'), t('analytics.kpi.leads'), t('analytics.kpi.converted')],
    rows: data.campaigns.map((row) => [
      row.name ?? t('analytics.hiddenCampaign'),
      text(row.leads),
      text(row.converted),
    ]),
  }),
  velocity: (data, { t }) => ({
    header: [
      t('analytics.col.pipeline'),
      t('analytics.velocity.stage'),
      t('analytics.velocity.stays'),
      t('analytics.velocity.days'),
    ],
    rows: data.stage_velocity.map((row) => [
      row.pipeline_key,
      row.name,
      text(row.stays),
      text(row.average_days),
    ]),
  }),
  loss_reasons: (data, { t }) => ({
    header: [t('analytics.reason'), t('analytics.deals')],
    rows: (data.win_loss.reasons ?? []).map((row) => [
      row.reason ?? t('analytics.reasonNone'),
      text(row.deals),
    ]),
  }),
  agents: (data, { t }) => ({
    header: [
      t('analytics.agent'),
      t('analytics.kpi.leads'),
      t('analytics.kpi.converted'),
      t('analytics.kpi.openDeals'),
      t('analytics.kpi.wonDeals'),
      t('analytics.kpi.overdueTasks'),
    ],
    rows: data.agents.map((row) => [
      row.name ?? row.user_id,
      text(row.leads),
      text(row.converted),
      text(row.open_deals),
      text(row.won_deals),
      text(row.overdue_tasks),
    ]),
  }),
};

export async function buildSheet(report: Report, context: SheetContext): Promise<Sheet> {
  if (report === 'leads') return leadSheet(context);
  if (report === 'deals') return dealSheet(context);
  if (report === 'cohort') return cohortSheet(context);
  if (report === 'forecast') {
    if (!context.query.forecast) throw new Error('forecast export without its period');
    return forecastSheet({ ...context, query: context.query.forecast });
  }
  const data = await dashboard(context.pool, context.access, context.filters);
  return { ...TABLES[report](data, context), truncated: false };
}
