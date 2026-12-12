// The dashboard body (T-330): key figures, lead funnel, sources and campaigns as bar lists, stage
// velocity, win/loss with loss reasons, and the agent table. Every count links to the records
// behind it where a drilldown exists; values are what the API computed in the caller's scope.
import { formatNumber, isMessageKey, type Locale, type Translate } from '@lavin/i18n';
import { Table, type Column } from '@lavin/ui';
import { BarList, type BarListProps } from './BarList.tsx';
import { AgentTable } from './AgentTable.tsx';
import { CampaignRevenue } from './CampaignRevenue.tsx';
import { pageHref, type DashboardData, type DashboardFilters } from './dashboard-model.ts';
import { KpiTiles, type DrillHref } from './KpiTiles.tsx';

export interface DashboardViewProps {
  data: DashboardData;
  filters: DashboardFilters;
  t: Translate;
  locale: Locale;
}

interface SectionProps {
  data: DashboardData;
  t: Translate;
  locale: Locale;
  href: DrillHref;
}

export function statusLabel(t: Translate, status: string) {
  const key = `analytics.status.${status}`;
  return isMessageKey(key) ? t(key) : status;
}

function breakdowns({ data, t, href }: SectionProps): Omit<BarListProps, 'locale' | 'empty'>[] {
  const channel = (value: string) => (value === 'unknown' ? t('analytics.unknownChannel') : value);
  return [
    {
      title: t('analytics.funnel'),
      testId: 'funnel',
      rows: data.funnel.map((row) => ({
        key: row.status,
        label: statusLabel(t, row.status),
        value: row.leads,
        href: href('leads', { status: row.status }),
      })),
    },
    {
      title: t('analytics.sources'),
      testId: 'sources',
      rows: data.sources.map((row) => ({
        key: row.channel,
        label: channel(row.channel),
        value: row.leads,
        href: href('leads', { channel: row.channel }),
      })),
    },
    {
      title: t('analytics.campaigns'),
      testId: 'campaigns',
      rows: data.campaigns.map((row) => ({
        key: row.campaign_id,
        label: row.name ?? t('analytics.hiddenCampaign'),
        value: row.leads,
        href: href('leads', { campaign_id: row.campaign_id }),
      })),
    },
  ];
}

function Velocity({ data, t, locale }: SectionProps) {
  type Row = DashboardData['stage_velocity'][number];
  const columns: Column<Row>[] = [
    { key: 'stage', header: t('analytics.velocity.stage'), cell: (row) => row.name },
    {
      key: 'stays',
      header: t('analytics.velocity.stays'),
      align: 'end',
      cell: (row) => formatNumber(row.stays, locale),
    },
    {
      key: 'days',
      header: t('analytics.velocity.days'),
      align: 'end',
      cell: (row) => formatNumber(row.average_days, locale),
    },
  ];
  return (
    <section aria-labelledby="velocity" className="flex flex-col gap-2">
      <h2 id="velocity" className="text-base font-semibold">
        {t('analytics.velocity')}
      </h2>
      <Table
        caption={t('analytics.velocity')}
        locale={locale}
        rows={data.stage_velocity}
        rowKey={(row) => `${row.pipeline_key}:${row.stage}`}
        columns={columns}
      />
    </section>
  );
}

function LossReasons({ data, t, locale }: SectionProps) {
  type Row = NonNullable<DashboardData['win_loss']['reasons']>[number];
  const columns: Column<Row>[] = [
    {
      key: 'reason',
      header: t('analytics.reason'),
      cell: (row) => row.reason ?? t('analytics.reasonNone'),
    },
    {
      key: 'deals',
      header: t('analytics.deals'),
      align: 'end',
      cell: (row) => formatNumber(row.deals, locale),
    },
  ];
  const reasons = data.win_loss.reasons;
  return (
    <section aria-labelledby="win-loss" className="flex flex-col gap-2">
      <h2 id="win-loss" className="text-base font-semibold">
        {t('analytics.winLoss')}
      </h2>
      {reasons ? (
        <Table
          caption={t('analytics.reason')}
          locale={locale}
          rows={reasons}
          rowKey={(row) => row.reason ?? ''}
          columns={columns}
        />
      ) : null}
    </section>
  );
}

export function DashboardView({ data, filters, t, locale }: DashboardViewProps) {
  const href: DrillHref = (path, extra = {}) => pageHref(`/analytics/${path}`, filters, extra);
  const props = { data, t, locale, href };
  return (
    <div className="flex flex-col gap-6">
      <KpiTiles kpis={data.kpis} locale={locale} t={t} href={href} />
      <div className="grid gap-6 lg:grid-cols-3">
        {breakdowns(props).map((list) => (
          <BarList key={list.testId} {...list} locale={locale} empty={t('table.empty')} />
        ))}
      </div>
      {data.campaign_revenue ? (
        <CampaignRevenue revenue={data.campaign_revenue} t={t} locale={locale} />
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <Velocity {...props} />
        <LossReasons {...props} />
      </div>
      <AgentTable {...props} />
    </div>
  );
}
