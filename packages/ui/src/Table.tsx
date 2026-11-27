import { t, type Locale } from '@lavin/i18n';
import type { ReactNode } from 'react';
import { cx } from './cx.ts';

export interface Column<Row> {
  key: string;
  header: string;
  cell: (row: Row) => ReactNode;
  /** `end` for numbers and amounts. */
  align?: 'start' | 'end';
}

export interface TableProps<Row> {
  /** Read by screen readers; not shown. */
  caption: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  locale?: Locale;
}

const alignment = (align: Column<unknown>['align']) =>
  align === 'end' ? 'text-end' : 'text-start';

function TableBody<Row>({ columns, rows, rowKey, locale }: Omit<TableProps<Row>, 'caption'>) {
  if (rows.length === 0) {
    return (
      <tbody>
        <tr>
          <td colSpan={columns.length} className="px-4 py-6 text-center text-muted">
            {t('table.empty', {}, locale ?? 'fa')}
          </td>
        </tr>
      </tbody>
    );
  }
  return (
    <tbody>
      {rows.map((row) => (
        <tr key={rowKey(row)} className="border-t border-line">
          {columns.map((column) => (
            <td key={column.key} className={cx('px-4 py-2', alignment(column.align))}>
              {column.cell(row)}
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

export function Table<Row>({ caption, columns, rows, rowKey, locale = 'fa' }: TableProps<Row>) {
  return (
    <div className="overflow-x-auto rounded-control border border-line">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-subtle">
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cx('px-4 py-2 font-semibold text-ink', alignment(column.align))}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <TableBody columns={columns} rows={rows} rowKey={rowKey} locale={locale} />
      </table>
    </div>
  );
}
