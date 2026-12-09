// Agent activity of the dashboard (T-330): per person, leads they own, conversions, open and won
// deals, overdue tasks; counts link to the drilldown of that person.
import { formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Table, type Column } from '@lavin/ui';
import type { DashboardData } from './dashboard-model.ts';
import type { DrillHref } from './KpiTiles.tsx';

type Row = DashboardData['agents'][number];

interface AgentTableProps {
  data: DashboardData;
  t: Translate;
  locale: Locale;
  href: DrillHref;
}

function CountLink({ value, url, locale }: { value: number; url: string; locale: Locale }) {
  return (
    <a href={url} className="hover:underline">
      {formatNumber(value, locale)}
    </a>
  );
}

function columns({ t, locale, href }: Omit<AgentTableProps, 'data'>): Column<Row>[] {
  const link = (value: number, url: string) => (
    <CountLink value={value} url={url} locale={locale} />
  );
  const plain = (value: number) => formatNumber(value, locale);
  const deals = (outcome: string, row: Row) => href('deals', { outcome, owner_id: row.user_id });
  return [
    { key: 'name', header: t('analytics.agent'), cell: (row) => row.name ?? t('analytics.hidden') },
    {
      key: 'leads',
      header: t('analytics.kpi.leads'),
      align: 'end',
      cell: (row) => link(row.leads, href('leads', { owner_id: row.user_id })),
    },
    {
      key: 'converted',
      header: t('analytics.kpi.converted'),
      align: 'end',
      cell: (row) => plain(row.converted),
    },
    {
      key: 'open',
      header: t('analytics.kpi.openDeals'),
      align: 'end',
      cell: (row) => link(row.open_deals, deals('open', row)),
    },
    {
      key: 'won',
      header: t('analytics.kpi.wonDeals'),
      align: 'end',
      cell: (row) => link(row.won_deals, deals('won', row)),
    },
    {
      key: 'overdue',
      header: t('analytics.kpi.overdueTasks'),
      align: 'end',
      cell: (row) => plain(row.overdue_tasks),
    },
  ];
}

export function AgentTable({ data, ...rest }: AgentTableProps) {
  return (
    <section aria-labelledby="agents" className="flex flex-col gap-2">
      <h2 id="agents" className="text-base font-semibold">
        {rest.t('analytics.agents')}
      </h2>
      <Table
        caption={rest.t('analytics.agents')}
        locale={rest.locale}
        rows={data.agents}
        rowKey={(row) => row.user_id}
        columns={columns(rest)}
      />
    </section>
  );
}
