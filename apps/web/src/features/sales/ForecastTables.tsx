// Tables of the forecast page (T-504): one row per owner with its quota and figures (the owner's
// name opens its deals), the deals behind one owner's figures, and that owner's weekly trend.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import {
  figureText,
  forecastHref,
  percentText,
  type ForecastDeal,
  type ForecastRow,
  type ForecastSelection,
  type TrendPoint,
} from './forecast-model.ts';
import { amountText } from './quota-model.ts';

const cell = 'p-2 text-start align-top';
/** A calendar day (YYYY-MM-DD) in the reader's calendar. */
const dayText = (day: string, locale: Locale) =>
  formatDate(new Date(`${day}T12:00:00Z`), { locale, timeZone: 'UTC' });

interface Common {
  t: Translate;
  locale: Locale;
}

function OwnerRow(props: Common & { row: ForecastRow; selection: ForecastSelection }) {
  const { row, locale } = props;
  const name = row.owner_name ?? '—';
  const figure = (value: number | null) => figureText(value, locale);
  return (
    <tr className="border-b border-line">
      <td className={cell}>
        <Link className="underline" href={forecastHref(props.selection, row.owner_id)}>
          {name}
        </Link>
      </td>
      <td className={cell}>
        {row.quota ? amountText(row.quota.target_amount, row.quota.currency, locale) : '—'}
      </td>
      <td className={cell}>{figure(row.closed_won)}</td>
      <td className={cell}>{percentText(row.attainment, locale)}</td>
      <td className={cell}>{figure(row.weighted)}</td>
      <td className={cell}>{figure(row.commit)}</td>
      <td className={cell}>{figure(row.best_case)}</td>
      <td className={cell}>{figure(row.pipeline)}</td>
      <td className={cell}>{formatNumber(row.deals, locale)}</td>
    </tr>
  );
}

const HEADINGS = [
  'forecast.col.owner',
  'forecast.col.target',
  'forecast.col.closedWon',
  'forecast.col.attainment',
  'forecast.col.weighted',
  'forecast.col.commit',
  'forecast.col.bestCase',
  'forecast.col.pipeline',
  'forecast.col.deals',
] as const;

export function ForecastTable(
  props: Common & { rows: ForecastRow[]; selection: ForecastSelection },
) {
  const { t } = props;
  if (!props.rows.length) return <p className="text-sm">{t('forecast.empty')}</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line">
          {HEADINGS.map((key) => (
            <th key={key} className={cell}>
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.rows.map((row) => (
          <OwnerRow key={row.owner_id} {...props} row={row} />
        ))}
      </tbody>
    </table>
  );
}

function DealRow(props: Common & { deal: ForecastDeal }) {
  const { deal, t, locale } = props;
  return (
    <tr className="border-b border-line">
      <td className={cell}>
        <Link className="underline" href={`/crm/deals/${deal.id}`}>
          {deal.title || '—'}
        </Link>
      </td>
      <td className={cell}>{t(`forecast.status.${deal.status}`)}</td>
      <td className={cell}>{deal.category ? t(`crm.deal.category.${deal.category}`) : '—'}</td>
      <td className={cell}>{deal.expected_close ? dayText(deal.expected_close, locale) : '—'}</td>
      <td className={cell}>{percentText(deal.probability, locale)}</td>
      <td className={cell}>{figureText(deal.amount, locale)}</td>
      <td className={cell}>{figureText(deal.weighted, locale)}</td>
    </tr>
  );
}

export function DealTable(props: Common & { deals: ForecastDeal[] }) {
  const { t } = props;
  if (!props.deals.length) return <p className="text-sm">{t('forecast.deals.empty')}</p>;
  const headings = [
    'title',
    'status',
    'category',
    'expectedClose',
    'probability',
    'amount',
  ] as const;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line">
          {headings.map((key) => (
            <th key={key} className={cell}>
              {t(`forecast.deal.${key}`)}
            </th>
          ))}
          <th className={cell}>{t('forecast.col.weighted')}</th>
        </tr>
      </thead>
      <tbody>
        {props.deals.map((deal) => (
          <DealRow key={deal.id} {...props} deal={deal} />
        ))}
      </tbody>
    </table>
  );
}

export function TrendTable(props: Common & { points: TrendPoint[] }) {
  const { t, locale } = props;
  if (!props.points.length) return <p className="text-sm">{t('forecast.trend.empty')}</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line">
          <th className={cell}>{t('forecast.trend.week')}</th>
          <th className={cell}>{t('forecast.col.closedWon')}</th>
          <th className={cell}>{t('forecast.col.weighted')}</th>
          <th className={cell}>{t('forecast.col.commit')}</th>
        </tr>
      </thead>
      <tbody>
        {props.points.map((point) => (
          <tr key={point.week_start} className="border-b border-line">
            <td className={cell}>{dayText(point.week_start, locale)}</td>
            <td className={cell}>{figureText(point.closed_won, locale)}</td>
            <td className={cell}>{figureText(point.weighted, locale)}</td>
            <td className={cell}>{figureText(point.commit, locale)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
