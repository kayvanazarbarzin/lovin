// The lead cohort table (T-507): one row per creation month with its leads, won leads, rate and
// revenue, then one cell per month offset (12 = twelve or more) with the leads whose first deal
// was won then — each a link to those leads — and the revenue won in that month offset.
import {
  formatJalaliMonth,
  formatNumber,
  fromJalali,
  type Locale,
  type Translate,
} from '@lavin/i18n';
import { formatRate } from './dashboard-model.ts';
import {
  cellHref,
  LAST_OFFSET,
  type CohortCell,
  type CohortRow,
  type CohortSelection,
} from './cohort-model.ts';

const cell = 'p-2 text-start align-top';
const OFFSETS = Array.from({ length: LAST_OFFSET + 1 }, (_, offset) => offset);

export function monthLabel(month: string, locale: Locale) {
  const [year, number] = month.split('-').map(Number);
  return formatJalaliMonth(fromJalali({ year: year ?? 0, month: number ?? 1, day: 1 }), {
    locale,
  });
}

const offsetLabel = (offset: number) => (offset === LAST_OFFSET ? `${offset}+` : String(offset));

interface View {
  selection: CohortSelection;
  t: Translate;
  locale: Locale;
}

function OffsetCell(props: View & { row: CohortRow; item: CohortCell }) {
  const { item, locale } = props;
  if (!item.converted && !item.revenue) return <td className={cell}>·</td>;
  return (
    <td className={cell}>
      <a
        className="underline"
        href={cellHref(props.selection, props.row.month, item.offset)}
        dir="ltr"
      >
        {formatNumber(item.converted, locale)}
      </a>
      {item.revenue ? (
        <span className="block text-xs text-muted" dir="ltr">
          {formatNumber(item.revenue, locale)}
        </span>
      ) : null}
    </td>
  );
}

function Row(props: View & { row: CohortRow; money: boolean }) {
  const { row, locale } = props;
  return (
    <tr className="border-b border-line">
      <th scope="row" className={cell}>
        <a className="underline" href={cellHref(props.selection, row.month, null)}>
          {monthLabel(row.month, locale)}
        </a>
      </th>
      <td className={cell}>{formatNumber(row.leads, locale)}</td>
      <td className={cell}>{formatNumber(row.converted, locale)}</td>
      <td className={cell}>{formatRate(row.conversion_rate, locale)}</td>
      {props.money ? <td className={cell}>{formatNumber(row.revenue ?? 0, locale)}</td> : null}
      {row.cells.map((item) => (
        <OffsetCell key={item.offset} {...props} item={item} />
      ))}
    </tr>
  );
}

export function CohortTable(props: View & { rows: CohortRow[] }) {
  const { rows, t } = props;
  if (!rows.length) return <p className="text-sm">{t('cohort.empty')}</p>;
  const money = rows.some((row) => row.revenue !== undefined);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{t('cohort.title')}</caption>
        <thead>
          <tr className="border-b border-line">
            <th className={cell}>{t('cohort.col.month')}</th>
            <th className={cell}>{t('cohort.col.leads')}</th>
            <th className={cell}>{t('cohort.col.converted')}</th>
            <th className={cell}>{t('cohort.col.rate')}</th>
            {money ? <th className={cell}>{t('cohort.col.revenue')}</th> : null}
            {OFFSETS.map((offset) => (
              <th key={offset} className={cell}>
                {t('cohort.col.offset', { n: offsetLabel(offset) })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={row.month} {...props} row={row} money={money} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
