// The ad report table (T-505): per campaign one row per channel (UTM source) and a total row; each
// figure shows its data-quality label (an estimated or hand-typed figure is marked so) and its
// formula as a tooltip. A dash is an unknown figure (no rows), never zero.
import type { Locale, Translate } from '@lavin/i18n';
import { figureText } from '../sales/forecast-model.ts';
import {
  visibleKeys,
  type AdCampaignReport,
  type AdFigure,
  type AdFigures,
  type AdReport,
  type FigureKey,
} from './ads-model.ts';

const cell = 'p-2 text-start align-top';

interface Common {
  t: Translate;
  locale: Locale;
  keys: FigureKey[];
}

function FigureCell({
  figure,
  t,
  locale,
}: {
  figure: AdFigure | undefined;
  t: Translate;
  locale: Locale;
}) {
  if (!figure) return <td className={cell}>—</td>;
  const weak = figure.label === 'estimated' || figure.label === 'manual';
  return (
    <td className={cell} title={figure.formula}>
      <span dir="ltr">{figureText(figure.value, locale)}</span>
      {figure.label ? (
        <span
          className={`ms-1 rounded-control px-1 text-xs ${weak ? 'bg-subtle text-ink' : 'text-muted'}`}
        >
          {t(`ads.label.${figure.label}`)}
        </span>
      ) : null}
    </td>
  );
}

function FigureRow(props: Common & { name: string; figures: AdFigures; total?: boolean }) {
  return (
    <tr className={`border-b border-line ${props.total ? 'font-semibold' : ''}`}>
      <th scope="row" className={cell} dir="auto">
        {props.name}
      </th>
      {props.keys.map((key) => (
        <FigureCell key={key} figure={props.figures[key]} t={props.t} locale={props.locale} />
      ))}
    </tr>
  );
}

function CampaignTable(props: Common & { campaign: AdCampaignReport }) {
  const { campaign, t } = props;
  const id = `ads-${campaign.campaign_id}`;
  return (
    <section className="flex flex-col gap-2" aria-labelledby={id}>
      <h3 id={id} className="font-semibold" dir="auto">
        {campaign.name} <span className="text-sm text-muted">({campaign.currency})</span>
      </h3>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line">
            <th className={cell}>{t('ads.col.channel')}</th>
            {props.keys.map((key) => (
              <th key={key} className={cell}>
                {t(`ads.col.${key}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {campaign.channels.map((row) => (
            <FigureRow
              key={row.channel}
              {...props}
              name={row.channel || t('ads.unassigned')}
              figures={row}
            />
          ))}
          <FigureRow {...props} name={t('ads.total')} figures={campaign.total} total />
        </tbody>
      </table>
    </section>
  );
}

export function AdReportTable({
  report,
  t,
  locale,
}: {
  report: AdReport;
  t: Translate;
  locale: Locale;
}) {
  if (!report.campaigns.length) return <p className="text-sm">{t('ads.report.empty')}</p>;
  const keys = visibleKeys(report);
  return (
    <div className="flex flex-col gap-6">
      {report.campaigns.map((campaign) => (
        <CampaignTable
          key={campaign.campaign_id}
          campaign={campaign}
          t={t}
          locale={locale}
          keys={keys}
        />
      ))}
    </div>
  );
}
