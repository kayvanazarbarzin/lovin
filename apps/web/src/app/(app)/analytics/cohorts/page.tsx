// Lead cohorts (T-507, SALE-010): leads by Jalali creation month × months to their first won
// deal, with conversion rate and revenue, inside the user's dashboard scope; team and territory
// filters; a cell opens its leads; the table exports as CSV through the report export job. While
// `feature.sales.forecast` is off the page says so.
import type { Locale, Translate } from '@lavin/i18n';
import { CohortFilters } from '../../../../features/analytics/CohortFilters.tsx';
import { CohortTable, monthLabel } from '../../../../features/analytics/CohortTable.tsx';
import {
  cohortQuery,
  monthStart,
  readSelection,
  type CohortReport,
  type CohortSelection,
} from '../../../../features/analytics/cohort-model.ts';
import type { Drilldown, LeadItem } from '../../../../features/analytics/dashboard-model.ts';
import { LeadTable } from '../../../../features/analytics/DrilldownTables.tsx';
import { ExportButton } from '../../../../features/analytics/ExportButton.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../lib/auth/store.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
type Search = Record<string, string | string[] | undefined>;

async function loadCohorts(session: Session, selection: CohortSelection) {
  const response = await apiFetch(session, `/reports/sales/cohorts?${cohortQuery(selection)}`);
  if (response.status === 404) return 'disabled' as const;
  if (!response.ok) return null;
  return (await response.json()) as CohortReport;
}

async function loadCell(session: Session, selection: CohortSelection) {
  if (!selection.month) return null;
  const query = cohortQuery(selection);
  query.set('month', selection.month);
  if (selection.offset !== null) query.set('offset', String(selection.offset));
  const response = await apiFetch(session, `/reports/sales/cohorts/leads?${query}`);
  return response.ok ? ((await response.json()) as Drilldown<LeadItem>) : null;
}

function Cell(props: {
  cell: Drilldown<LeadItem>;
  selection: CohortSelection;
  t: Translate;
  locale: Locale;
}) {
  const { cell, selection, t, locale } = props;
  const month = monthLabel(selection.month ?? '', locale);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="cohort-cell">
      <h2 id="cohort-cell" className="text-lg font-semibold">
        {t('cohort.drill.title', { month })}
        {selection.offset === null
          ? null
          : ` — ${t('cohort.drill.offset', { n: selection.offset })}`}
      </h2>
      {cell.items.length ? (
        <LeadTable items={cell.items} t={t} locale={locale} />
      ) : (
        <p className="text-sm">{t('cohort.drill.empty')}</p>
      )}
      {cell.truncated ? <p className="text-sm">{t('cohort.drill.truncated')}</p> : null}
    </section>
  );
}

export default async function CohortPage(props: { searchParams: Promise<Search> }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/analytics/cohorts');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'analytics.dashboard.view')) return <Forbidden title="cohort.title" />;
  const selection = readSelection(await props.searchParams);
  const report = await loadCohorts(session, selection);
  const ready = report && report !== 'disabled';
  const cell = ready ? await loadCell(session, selection) : null;
  const filter = {
    from: monthStart(selection.from),
    to: monthStart(selection.to, true),
    ...(selection.team ? { team_id: selection.team } : {}),
    ...(selection.territory ? { territory_id: selection.territory } : {}),
  };
  return (
    <main className="flex flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('cohort.title')}</h1>
      {ready ? (
        <>
          <CohortFilters selection={selection} options={report.options} t={t} locale={locale} />
          <p className="text-sm">{t('cohort.note')}</p>
          {allows(permissions, 'analytics.data.export') ? (
            <ExportButton reports={['cohort']} filter={filter} />
          ) : null}
          <CohortTable rows={report.rows} selection={selection} t={t} locale={locale} />
          {cell ? <Cell cell={cell} selection={selection} t={t} locale={locale} /> : null}
        </>
      ) : (
        <p role="status">{t(report ? 'quota.disabled' : 'common.error')}</p>
      )}
    </main>
  );
}
