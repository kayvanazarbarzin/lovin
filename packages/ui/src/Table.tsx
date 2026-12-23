import { t, type Locale } from '@lavin/i18n';
import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx.ts';
import { ScrollFrame } from './ScrollFrame.tsx';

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

/** The frame of a table whose rows the page writes itself: own surface and horizontal scroll. */
export function DataTable({ className, ...props }: ComponentProps<'table'>) {
  return (
    <ScrollFrame>
      <table
        className={cx(
          'w-full border-collapse text-start text-sm [&_thead]:bg-subtle',
          '[&_tbody>tr:last-child]:border-b-0 [&>caption:not(.sr-only)]:p-2',
          className,
        )}
        {...props}
      />
    </ScrollFrame>
  );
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
    <DataTable>
      <caption className="sr-only">{caption}</caption>
      <thead>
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
    </DataTable>
  );
}
