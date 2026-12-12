// Revenue by campaign on the sales dashboard (T-507): the period's won deals credited to campaigns
// by the attribution model named in the URL (`attribution_model`, default first touch), from the
// last attribution computation. The API sends it only with the attribution flag and money rights.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Table, type Column } from '@lavin/ui';
import type { DashboardData } from './dashboard-model.ts';

type Revenue = NonNullable<DashboardData['campaign_revenue']>;
type Row = Revenue['items'][number];

function revenueColumns(t: Translate, locale: Locale): Column<Row>[] {
  return [
    {
      key: 'campaign',
      header: t('analytics.campaign'),
      cell: (row) => row.name ?? t('analytics.hiddenCampaign'),
    },
    {
      key: 'deals',
      header: t('analytics.campaignRevenue.deals'),
      align: 'end',
      cell: (row) => formatNumber(row.deals, locale),
    },
    {
      key: 'revenue',
      header: t('analytics.campaignRevenue.revenue'),
      align: 'end',
      cell: (row) => formatNumber(row.revenue, locale),
    },
  ];
}

export function CampaignRevenue(props: { revenue: Revenue; t: Translate; locale: Locale }) {
  const { revenue, t, locale } = props;
  const at = revenue.refreshed_at
    ? formatDate(new Date(revenue.refreshed_at), { locale, withTime: true })
    : t('analytics.campaignRevenue.never');
  return (
    <section aria-labelledby="campaign-revenue" className="flex flex-col gap-2">
      <h2 id="campaign-revenue" className="text-base font-semibold">
        {t('analytics.campaignRevenue')}
      </h2>
      <p className="text-sm text-muted">
        {t('analytics.campaignRevenue.note', {
          model: t(`attribution.model.${revenue.model}`),
          at,
        })}
      </p>
      {revenue.items.length ? (
        <Table
          caption={t('analytics.campaignRevenue')}
          locale={locale}
          rows={revenue.items}
          rowKey={(row) => row.campaign_id}
          columns={revenueColumns(t, locale)}
        />
      ) : (
        <p className="text-sm">{t('analytics.campaignRevenue.empty')}</p>
      )}
    </section>
  );
}
