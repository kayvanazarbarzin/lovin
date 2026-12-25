// The broadcasts a person made or may approve (T-614), newest first.
import { formatDate, formatNumber, isMessageKey, type Locale, type Translate } from '@lavin/i18n';
import { Table, type Column } from '@lavin/ui';
import { headline, type Broadcast } from './broadcast-model.ts';

/** The account's name, or its channel when the reader may not know the name. */
export function accountText(broadcast: Broadcast, names: Record<string, string>, t: Translate) {
  const key = `channels.provider.${broadcast.provider}`;
  return names[broadcast.account_id] ?? (isMessageKey(key) ? t(key) : broadcast.provider);
}

interface TableProps {
  items: Broadcast[];
  names: Record<string, string>;
  t: Translate;
  locale: Locale;
}

function columns({ names, t, locale }: TableProps): Column<Broadcast>[] {
  const link = (row: Broadcast) => (
    <a href={`/broadcasts/${row.id}`} className="text-brand-700 underline" dir="auto">
      {headline(row)}
    </a>
  );
  const created = (row: Broadcast) =>
    formatDate(new Date(row.created_at), { locale, withTime: true });
  return [
    { key: 'message', header: t('broadcast.message'), cell: link },
    {
      key: 'status',
      header: t('broadcast.status'),
      cell: (row) => t(`broadcast.status.${row.status}`),
    },
    {
      key: 'account',
      header: t('broadcast.account'),
      cell: (row) => accountText(row, names, t),
    },
    {
      key: 'count',
      header: t('broadcast.audience'),
      cell: (row) => formatNumber(row.contact_count, locale),
    },
    {
      key: 'creator',
      header: t('broadcast.creator'),
      cell: (row) => row.created_by_name ?? '—',
    },
    { key: 'created', header: t('broadcast.created'), cell: created },
  ];
}

export function BroadcastTable(props: TableProps) {
  return (
    <Table
      caption={props.t('broadcast.title')}
      locale={props.locale}
      rows={props.items}
      rowKey={(row) => row.id}
      columns={columns(props)}
    />
  );
}
