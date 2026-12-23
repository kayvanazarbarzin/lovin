// The ROI table (T-329 report, T-506 page): one row per campaign and the unknown bucket (leads and
// won deals no campaign can be credited with). A dash is an unknown figure, never zero; rates show
// as percentages (the API sends fractions); each computed figure keeps its formula as a tooltip.
import type { Locale, Translate } from '@lavin/i18n';
import { DataTable } from '@lavin/ui';
import { figureText, percentText } from '../sales/forecast-model.ts';
import { roiColumns, type RoiColumn, type RoiFigure, type RoiReport } from './attribution-model.ts';

const cell = 'p-2 text-start align-top';
const RATES: RoiColumn[] = ['conversion_rate', 'roi'];

function Figure(props: { column: RoiColumn; figure: RoiFigure | undefined; locale: Locale }) {
  const { figure, locale } = props;
  if (!figure) return <td className={cell}>—</td>;
  const text = RATES.includes(props.column)
    ? percentText(figure.value === null ? null : figure.value * 100, locale)
    : figureText(figure.value, locale);
  return (
    <td className={cell} title={figure.formula}>
      <span dir="ltr">{text}</span>
    </td>
  );
}

function UnknownRow(props: {
  columns: RoiColumn[];
  unknown: Partial<Record<RoiColumn, RoiFigure>>;
  t: Translate;
  locale: Locale;
}) {
  return (
    <tr className="border-b border-line text-muted">
      <th scope="row" className={cell}>
        {props.t('roi.unknown')}
      </th>
      {props.columns.map((column) => (
        <Figure key={column} column={column} figure={props.unknown[column]} locale={props.locale} />
      ))}
    </tr>
  );
}

export function RoiTable(props: { report: RoiReport; t: Translate; locale: Locale }) {
  const { report, t, locale } = props;
  if (!report.campaigns.length) return <p className="text-sm">{t('roi.empty')}</p>;
  const columns = roiColumns(report);
  const unknown: Partial<Record<RoiColumn, RoiFigure>> = report.unknown;
  return (
    <DataTable>
      <caption className="sr-only">{t('roi.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('roi.col.campaign')}</th>
          {columns.map((column) => (
            <th scope="col" key={column}>
              {t(`roi.col.${column}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {report.campaigns.map((campaign) => (
          <tr key={campaign.campaign_id} className="border-b border-line">
            <th scope="row" className={cell} dir="auto">
              {campaign.name} <span className="text-xs text-muted">({campaign.currency})</span>
            </th>
            {columns.map((column) => (
              <Figure key={column} column={column} figure={campaign[column]} locale={locale} />
            ))}
          </tr>
        ))}
        <UnknownRow columns={columns} unknown={unknown} t={t} locale={locale} />
      </tbody>
    </DataTable>
  );
}
