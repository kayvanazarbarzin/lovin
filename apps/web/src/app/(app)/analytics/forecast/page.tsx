// Sales forecast (T-504, SALE-010): per Jalali month or quarter and per owner (user, team,
// territory or customer group) the quota, closed-won to date, attainment, weighted pipeline and
// the commit / best case / pipeline categories, inside the user's `sales.quota.view` scope. An
// owner's name opens the deals behind its figures and its weekly trend; the table exports as CSV
// through the report export job. While `feature.sales.forecast` is off the page says so.
import type { Locale, Translate } from '@lavin/i18n';
import { ExportButton } from '../../../../features/analytics/ExportButton.tsx';
import { ForecastFilters } from '../../../../features/sales/ForecastFilters.tsx';
import { loadForecast, type ForecastPageData } from '../../../../features/sales/forecast-load.ts';
import { selectionOf, type ForecastSelection } from '../../../../features/sales/forecast-model.ts';
import {
  DealTable,
  ForecastTable,
  TrendTable,
} from '../../../../features/sales/ForecastTables.tsx';
import { periodLabel } from '../../../../features/sales/quota-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

interface View {
  data: ForecastPageData;
  selection: ForecastSelection;
  t: Translate;
  locale: Locale;
}

function OwnerDetail({ data, selection, t, locale }: View) {
  const row = data.report.items.find((item) => item.owner_id === selection.owner);
  const name = row?.owner_name ?? '—';
  return (
    <>
      <section className="flex flex-col gap-3" aria-labelledby="owner-deals">
        <h2 id="owner-deals" className="text-lg font-semibold">
          {t('forecast.deals.title', { name })}
        </h2>
        <DealTable deals={data.deals ?? []} t={t} locale={locale} />
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="owner-trend">
        <h2 id="owner-trend" className="text-lg font-semibold">
          {t('forecast.trend.title', { name })}
        </h2>
        <TrendTable points={data.trend ?? []} t={t} locale={locale} />
      </section>
    </>
  );
}

function Report(props: View & { exportable: boolean }) {
  const { data, selection, t, locale } = props;
  const { kind, year, number, by } = selection;
  return (
    <>
      <section className="flex flex-col gap-3" aria-labelledby="forecast-table">
        <h2 id="forecast-table" className="text-lg font-semibold">
          {periodLabel(selection, t, locale)}
        </h2>
        <ForecastTable rows={data.report.items} selection={selection} t={t} locale={locale} />
        {props.exportable ? (
          <ExportButton reports={['forecast']} filter={{}} forecast={{ kind, year, number, by }} />
        ) : null}
      </section>
      {selection.owner ? <OwnerDetail {...props} /> : null}
    </>
  );
}

type Search = Partial<Record<'kind' | 'year' | 'number' | 'by' | 'owner', string>>;

export default async function ForecastPage(props: { searchParams: Promise<Search> }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/analytics/forecast');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'sales.quota.view')) return <Forbidden title="forecast.title" />;
  const selection = selectionOf(await props.searchParams);
  const data = await loadForecast(session, selection);
  const exportable = allows(permissions, 'analytics.data.export');
  return (
    <main className="flex max-w-6xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('forecast.title')}</h1>
      {data === 'disabled' || !data ? (
        <p role="status">{t(data ? 'quota.disabled' : 'common.error')}</p>
      ) : (
        <>
          <ForecastFilters selection={selection} />
          <Report data={data} selection={selection} t={t} locale={locale} exportable={exportable} />
        </>
      )}
    </main>
  );
}
