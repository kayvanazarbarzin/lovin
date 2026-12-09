// The records behind a dashboard figure (T-330). Personal data and amounts show only when the API
// sent them (the caller's `crm.lead.export` scope, financial scope and field policy); otherwise
// the cell shows a dash.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi, Table, type Column } from '@lavin/ui';
import type { DealItem, LeadItem } from './dashboard-model.ts';
import { statusLabel } from './DashboardView.tsx';

interface TableProps<Item> {
  items: Item[];
  t: Translate;
  locale: Locale;
}

type Context = Omit<TableProps<unknown>, 'items'>;

const optional = (t: Translate, value: string | undefined, ltr = false) => {
  if (!value) return t('analytics.hidden');
  return ltr ? <Bidi dir="ltr">{value}</Bidi> : value;
};

const created = ({ t, locale }: Context) => ({
  key: 'created',
  header: t('analytics.col.createdAt'),
  cell: (row: { created_at: string }) => formatDate(new Date(row.created_at), { locale }),
});

function leadColumns(context: Context): Column<LeadItem>[] {
  const { t } = context;
  const channel = (value: string) => (value === 'unknown' ? t('analytics.unknownChannel') : value);
  return [
    created(context),
    { key: 'status', header: t('analytics.col.status'), cell: (row) => statusLabel(t, row.status) },
    { key: 'channel', header: t('analytics.channel'), cell: (row) => channel(row.channel) },
    { key: 'name', header: t('analytics.col.name'), cell: (row) => optional(t, row.full_name) },
    { key: 'phone', header: t('analytics.col.phone'), cell: (row) => optional(t, row.phone, true) },
    { key: 'email', header: t('analytics.col.email'), cell: (row) => optional(t, row.email, true) },
    {
      key: 'company',
      header: t('analytics.col.company'),
      cell: (row) => optional(t, row.company_name),
    },
  ];
}

function dealColumns(context: Context): Column<DealItem>[] {
  const { t, locale } = context;
  const amount = (row: DealItem) =>
    typeof row.amount === 'number' ? formatNumber(row.amount, locale) : t('analytics.hidden');
  return [
    created(context),
    { key: 'title', header: t('analytics.col.title'), cell: (row) => row.title ?? '' },
    {
      key: 'outcome',
      header: t('analytics.col.outcome'),
      cell: (row) => t(`analytics.outcome.${row.outcome}`),
    },
    { key: 'amount', header: t('analytics.col.amount'), align: 'end', cell: amount },
    { key: 'reason', header: t('analytics.reason'), cell: (row) => optional(t, row.lost_reason) },
  ];
}

export function LeadTable({ items, t, locale }: TableProps<LeadItem>) {
  return (
    <Table
      caption={t('analytics.leads.title')}
      locale={locale}
      rows={items}
      rowKey={(row) => row.id}
      columns={leadColumns({ t, locale })}
    />
  );
}

export function DealTable({ items, t, locale }: TableProps<DealItem>) {
  return (
    <Table
      caption={t('analytics.deals.title')}
      locale={locale}
      rows={items}
      rowKey={(row) => row.id}
      columns={dealColumns({ t, locale })}
    />
  );
}
