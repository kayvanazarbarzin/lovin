// The figures of the task flow report (T-613): how long finished cards took, for the whole board and
// per team, and how long cards stay in each column. The bars repeat the text beside them, so they are
// hidden from screen readers.
import { formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { DataTable, Table } from '@lavin/ui';
import { durationText, type FlowReport, type FlowStats } from './flow-model.ts';

interface FlowProps {
  report: FlowReport;
  t: Translate;
  locale: Locale;
}
const FIGURES = ['avg', 'p50', 'p85'] as const;
const SPANS = ['lead', 'cycle'] as const;
const cell = 'px-4 py-2 text-start';

interface TeamRow {
  key: string;
  name: string;
  completed: number;
  lead: FlowStats;
  cycle: FlowStats;
}

/** The whole board first, then its teams. */
function teamRows({ report, t }: FlowProps): TeamRow[] {
  const { completed, lead_time, cycle_time } = report;
  if (!lead_time || !cycle_time) return [];
  const teams = report.by_team.map((team) => ({
    key: team.team_id ?? 'none',
    name: team.team_name ?? t('taskFlow.noTeam'),
    completed: team.completed,
    lead: team.lead_time,
    cycle: team.cycle_time,
  }));
  const whole = { key: 'whole', name: t('taskFlow.allTeams'), completed };
  return [{ ...whole, lead: lead_time, cycle: cycle_time }, ...teams];
}

function Head({ t }: { t: Translate }) {
  const heading = `${cell} font-semibold text-ink`;
  return (
    <thead>
      <tr>
        <th scope="col" rowSpan={2} className={heading}>
          {t('analytics.team')}
        </th>
        <th scope="col" rowSpan={2} className={heading}>
          {t('taskFlow.completed')}
        </th>
        {SPANS.map((span) => (
          <th key={span} scope="colgroup" colSpan={3} className={`${heading} border-s border-line`}>
            {t(`taskFlow.${span}`)}
          </th>
        ))}
      </tr>
      <tr>
        {SPANS.flatMap((span) =>
          FIGURES.map((figure) => (
            <th key={span + figure} scope="col" className={`${cell} font-medium text-muted`}>
              {t(`taskFlow.${figure}`)}
            </th>
          )),
        )}
      </tr>
    </thead>
  );
}

export function TeamTimes(props: FlowProps) {
  const { t, locale } = props;
  return (
    <section aria-labelledby="flow-teams" className="flex flex-col gap-2">
      <h2 id="flow-teams">{t('taskFlow.teams')}</h2>
      <DataTable>
        <caption className="sr-only">{t('taskFlow.teams')}</caption>
        <Head t={t} />
        <tbody>
          {teamRows(props).map((row) => (
            <tr key={row.key} className="border-t border-line first:font-semibold">
              <th scope="row" className={`${cell} font-[inherit]`}>
                {row.name}
              </th>
              <td className={cell}>{formatNumber(row.completed, locale)}</td>
              {SPANS.flatMap((span) =>
                FIGURES.map((figure) => (
                  <td key={span + figure} className={`${cell} whitespace-nowrap`}>
                    {durationText(row[span][`${figure}_seconds`], t, locale)}
                  </td>
                )),
              )}
            </tr>
          ))}
        </tbody>
      </DataTable>
      <p className="text-sm text-muted">{t('taskFlow.note')}</p>
    </section>
  );
}

function Stay(props: { seconds: number | null; longest: number; t: Translate; locale: Locale }) {
  const { seconds, longest, t, locale } = props;
  if (seconds === null) return '—';
  return (
    <span className="grid grid-cols-[minmax(8rem,auto)_minmax(4rem,1fr)] items-center gap-3">
      <span className="whitespace-nowrap">{durationText(seconds, t, locale)}</span>
      <span
        aria-hidden="true"
        className="h-3 rounded-e-[4px] bg-brand-600"
        style={{ inlineSize: `${(seconds / longest) * 100}%` }}
      />
    </span>
  );
}

export function ColumnTimes({ report, t, locale }: FlowProps) {
  const longest = Math.max(1, ...report.by_column.map((column) => column.avg_seconds ?? 0));
  return (
    <section aria-labelledby="flow-columns" className="flex flex-col gap-2">
      <h2 id="flow-columns">{t('taskFlow.columns')}</h2>
      <Table
        caption={t('taskFlow.columns')}
        locale={locale}
        rows={report.by_column}
        rowKey={(row) => row.column_id}
        columns={[
          { key: 'name', header: t('taskFlow.column'), cell: (row) => row.name },
          {
            key: 'stay',
            header: t('taskFlow.stay'),
            cell: (row) => <Stay seconds={row.avg_seconds} {...{ longest, t, locale }} />,
          },
          {
            key: 'samples',
            header: t('taskFlow.samples'),
            cell: (row) => formatNumber(row.samples, locale),
          },
        ]}
      />
    </section>
  );
}
