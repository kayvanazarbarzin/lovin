'use client';
// The product lines of a deal (T-554): ERP products with a quantity and a percentage discount, the
// net total (the deal's amount), the VAT rate the organisation set and the total with tax. The API
// prices every line and checks the scope and the version; without `crm.deal.edit` they are read-only.
import { formatNumber, type MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { saveDealLines } from '../../app/(app)/crm/deals/line-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  LINE_PROBLEMS,
  linesBody,
  rowOf,
  rowsOf,
  savedNet,
  type DealLines,
  type ErpProduct,
  type LineRow,
} from './deal-lines-model.ts';
import { ProductPicker } from './ProductPicker.tsx';

type LineMessage = { key: MessageKey; params?: Record<string, number>; error: boolean } | null;

const CELL_INPUT =
  'h-8 w-24 rounded-control border border-line bg-surface px-2 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

function useLines(view: DealLines) {
  const router = useRouter();
  const [saved, setSaved] = useState(view);
  const [rows, setRows] = useState(() => rowsOf(view));
  const [message, setMessage] = useState<LineMessage>(null);
  const [busy, setBusy] = useState(false);
  const change = (index: number, patch: Partial<LineRow>) =>
    setRows((current) => current.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const remove = (index: number) => setRows((current) => current.filter((_, at) => at !== index));
  const add = (product: ErpProduct) => setRows((current) => [...current, rowOf(product)]);
  async function save() {
    const body = linesBody(rows);
    if ('problem' in body)
      return setMessage({ key: body.problem, params: { row: body.row }, error: true });
    setBusy(true);
    const outcome = await saveDealLines({ dealId: saved.deal_id, version: saved.version, ...body });
    setBusy(false);
    if (!outcome.ok) return setMessage({ key: problemKey(LINE_PROBLEMS, outcome), error: true });
    setSaved(outcome.value);
    setRows(rowsOf(outcome.value));
    setMessage({ key: 'dealLines.saved', error: false });
    router.refresh();
  }
  const dirty = JSON.stringify(rows) !== JSON.stringify(rowsOf(saved));
  return { saved, rows, change, remove, add, save, message, busy, dirty };
}

type Lines = ReturnType<typeof useLines>;

type CellProps = { lines: Lines; index: number; editable: boolean };

function LineField({
  lines,
  index,
  editable,
  name,
}: CellProps & { name: 'quantity' | 'discount' }) {
  const t = useT();
  const locale = useLocale();
  const row = lines.rows[index] as LineRow;
  if (!editable) return <>{formatNumber(Number(row[name]), locale)}</>;
  const label = name === 'quantity' ? 'dealLines.quantityOf' : 'dealLines.discountOf';
  return (
    <input
      className={CELL_INPUT}
      value={row[name]}
      inputMode="decimal"
      dir="ltr"
      maxLength={20}
      aria-label={t(label, { name: row.name })}
      onChange={(event) => lines.change(index, { [name]: event.target.value })}
    />
  );
}

function RemoveCell({ lines, index }: CellProps) {
  const t = useT();
  return (
    <td className="p-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={t('dealLines.removeOf', { name: (lines.rows[index] as LineRow).name })}
        onClick={() => lines.remove(index)}
      >
        {t('dealLines.remove')}
      </Button>
    </td>
  );
}

function LineCells(props: CellProps) {
  const locale = useLocale();
  const row = props.lines.rows[props.index] as LineRow;
  const amount = (value: number | null) => (value === null ? '—' : formatNumber(value, locale));
  return (
    <tr className="border-b border-line">
      <td className="p-2">
        <bdi>{row.name}</bdi>
        {row.code ? (
          <span className="ms-2 text-xs text-muted" dir="ltr">
            {row.code}
          </span>
        ) : null}
      </td>
      <td className="p-2">
        <LineField {...props} name="quantity" />
      </td>
      <td className="p-2">
        <bdi>{row.unit ?? '—'}</bdi>
      </td>
      <td className="p-2">{amount(row.unit_price)}</td>
      <td className="p-2">
        <LineField {...props} name="discount" />
      </td>
      <td className="p-2" data-testid="deal-line-net">
        {amount(savedNet(props.lines.saved, row))}
      </td>
      {props.editable ? <RemoveCell {...props} /> : null}
    </tr>
  );
}

const HEADS = [
  'dealLines.column.product',
  'dealLines.column.quantity',
  'dealLines.column.unit',
  'dealLines.column.unitPrice',
  'dealLines.column.discount',
  'dealLines.column.net',
] as const;

function LineTable({ lines, editable }: { lines: Lines; editable: boolean }) {
  const t = useT();
  if (lines.rows.length === 0) return <p className="text-sm text-muted">{t('dealLines.none')}</p>;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('dealLines.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          {HEADS.map((key) => (
            <th key={key} className="p-2 text-start">
              {t(key)}
            </th>
          ))}
          {editable ? <th className="p-2 text-start">{t('dealLines.column.actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {lines.rows.map((row, index) => (
          <LineCells key={row.product_id} lines={lines} index={index} editable={editable} />
        ))}
      </tbody>
    </table>
  );
}

function Totals({ view, dirty }: { view: DealLines; dirty: boolean }) {
  const t = useT();
  const locale = useLocale();
  const money = (value: number) => (
    <>
      {formatNumber(value, locale)} <bdi>{view.currency ?? ''}</bdi>
    </>
  );
  return (
    <div className="flex flex-col gap-1">
      <dl
        className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
        data-testid="deal-line-totals"
      >
        <dt>{t('dealLines.total.net')}</dt>
        <dd>{money(view.net_total)}</dd>
        <dt>{t('dealLines.total.vat', { percent: view.vat_percent })}</dt>
        <dd>{money(view.vat)}</dd>
        <dt className="font-semibold">{t('dealLines.total.gross')}</dt>
        <dd className="font-semibold">{money(view.gross_total)}</dd>
      </dl>
      {dirty ? <p className="text-xs text-muted">{t('dealLines.totalsSaved')}</p> : null}
    </div>
  );
}

function LineNotice({ message }: { message: LineMessage }) {
  const t = useT();
  if (!message) return null;
  return (
    <p
      role={message.error ? 'alert' : 'status'}
      className={message.error ? 'text-sm text-danger-600' : 'text-sm text-success-600'}
    >
      {t(message.key, message.params)}
    </p>
  );
}

/** Shown while ERP lines are on for the tenant and the deal is in the caller's scope. */
export function DealLinesSection({ view, editable }: { view: DealLines; editable: boolean }) {
  const t = useT();
  const lines = useLines(view);
  return (
    <section
      aria-labelledby="deal-lines-title"
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h2 id="deal-lines-title" className="font-semibold">
        {t('dealLines.title')}
      </h2>
      <p className="text-sm text-muted">{t('dealLines.intro')}</p>
      {editable ? (
        <ProductPicker
          chosen={new Set(lines.rows.map((row) => row.product_id))}
          onAdd={lines.add}
        />
      ) : null}
      <form
        aria-label={t('dealLines.title')}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void lines.save();
        }}
      >
        <LineTable lines={lines} editable={editable} />
        <Totals view={lines.saved} dirty={lines.dirty} />
        <LineNotice message={lines.message} />
        {editable ? (
          <div>
            <Button type="submit" disabled={lines.busy || !lines.dirty}>
              {t('dealLines.save')}
            </Button>
          </div>
        ) : null}
      </form>
    </section>
  );
}
