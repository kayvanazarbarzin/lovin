// Credited revenue of one campaign per channel under the chosen model (T-506): deals are summed
// shares (a deal shared by two channels counts as parts), revenue shows only inside the financial
// scope. The heading names when the credits were computed and with which window.
import { formatDate, type Locale, type Translate } from '@lavin/i18n';
import { Bidi, DataTable } from '@lavin/ui';
import { figureText } from '../sales/forecast-model.ts';
import type { AttributionCampaign, AttributionReport } from './attribution-model.ts';

const cell = 'p-2 text-start align-top';

export function refreshedText(report: AttributionReport, t: Translate, locale: Locale) {
  if (!report.refreshed_at) return t('attribution.never');
  return t('attribution.refreshed', {
    at: formatDate(new Date(report.refreshed_at), { locale, withTime: true }),
    lookback: String(report.lookback_days ?? ''),
    halfLife: String(report.half_life_days ?? ''),
  });
}

type Row = { name: string; deals: number; touches: number; revenue?: number };

function CreditRow(props: { row: Row; money: boolean; total: boolean; locale: Locale }) {
  const { row, locale } = props;
  return (
    <tr className={`border-b border-line ${props.total ? 'font-semibold' : ''}`}>
      <th scope="row" className={cell} dir="auto">
        {row.name}
      </th>
      <td className={cell}>
        <Bidi dir="ltr">{figureText(row.deals, locale)}</Bidi>
      </td>
      <td className={cell}>
        <Bidi dir="ltr">{figureText(row.touches, locale)}</Bidi>
      </td>
      {props.money ? (
        <td className={cell}>
          <Bidi dir="ltr">{figureText(row.revenue ?? null, locale)}</Bidi>
        </td>
      ) : null}
    </tr>
  );
}

export function AttributionTable(props: {
  campaign: AttributionCampaign | undefined;
  t: Translate;
  locale: Locale;
}) {
  const { campaign, t, locale } = props;
  if (!campaign || !campaign.channels.length)
    return <p className="text-sm">{t('attribution.empty')}</p>;
  const money = campaign.revenue !== undefined;
  const rows: Row[] = [
    ...campaign.channels.map((row) => ({ ...row, name: row.channel || t('ads.unassigned') })),
    { ...campaign, name: t('ads.total') },
  ];
  return (
    <DataTable>
      <caption className="sr-only">{t('attribution.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('ads.col.channel')}</th>
          <th scope="col">{t('attribution.col.deals')}</th>
          <th scope="col">{t('attribution.col.touches')}</th>
          {money ? <th scope="col">{t('attribution.col.revenue')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <CreditRow
            key={row.name}
            row={row}
            money={money}
            total={index === rows.length - 1}
            locale={locale}
          />
        ))}
      </tbody>
    </DataTable>
  );
}
