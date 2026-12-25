// Task flow report (T-613, T-119): how long the cards of one board took, from
// `GET /reports/tasks/flow`, for the board and days in the address (30 days by default). The API
// counts only cards the reader may see; without `tasks.task.view` the forbidden page shows.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { lastDay } from '../../../../features/analytics/dashboard-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import {
  apiQuery,
  durationText,
  pageHref,
  pickBoard,
  readSelection,
  type BoardOption,
  type FlowReport,
} from '../../../../features/tasks/flow-model.ts';
import { FlowFilters } from '../../../../features/tasks/FlowFilters.tsx';
import { ColumnTimes, TeamTimes } from '../../../../features/tasks/FlowTables.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

/** The answer in one sentence: how many cards ended and how long most of them took. */
function Summary({ report, t, locale }: { report: FlowReport; t: Translate; locale: Locale }) {
  if (!report.lead_time) return <p data-testid="summary">{t('taskFlow.empty')}</p>;
  return (
    <p data-testid="summary">
      {t('taskFlow.summary', {
        count: formatNumber(report.completed, locale),
        half: durationText(report.lead_time.p50_seconds, t, locale),
        most: durationText(report.lead_time.p85_seconds, t, locale),
      })}
    </p>
  );
}

function Report({ report, t, locale }: { report: FlowReport; t: Translate; locale: Locale }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted" data-testid="period">
          {t('analytics.period', {
            from: formatDate(new Date(report.from), { locale }),
            to: formatDate(new Date(lastDay(report.to)), { locale }),
          })}
        </p>
        <Summary report={report} t={t} locale={locale} />
      </div>
      {report.completed > 0 ? <TeamTimes report={report} t={t} locale={locale} /> : null}
      <ColumnTimes report={report} t={t} locale={locale} />
    </>
  );
}

export default async function TaskFlowPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const selection = readSelection(await props.searchParams);
  const session = await requireSession(pageHref(selection));
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const list = await apiFetch(session, '/tasks/boards');
  if (list.status === 403) return <Forbidden title="taskFlow.title" />;
  if (!list.ok) throw new Error(`boards: ${list.status}`);
  const boards = (await list.json()) as BoardOption[];
  const board = pickBoard(boards, selection.board);
  if (!board)
    return (
      <main className="flex flex-col gap-4 p-6">
        <h1>{t('taskFlow.title')}</h1>
        <p className="text-muted">{t('tasks.boards.empty')}</p>
      </main>
    );
  const response = await apiFetch(session, `/reports/tasks/flow?${apiQuery(board.id, selection)}`);
  // 400: the last day is before the first one; the filters stay so that it can be corrected.
  if (!response.ok && response.status !== 400) throw new Error(`task flow: ${response.status}`);
  const report = response.ok ? ((await response.json()) as FlowReport) : null;
  const days = report ? { from: report.from, to: lastDay(report.to), ...selection } : selection;
  return (
    <main className="flex flex-col gap-6 p-6">
      <h1>{t('taskFlow.title')}</h1>
      <FlowFilters boards={boards} board={board.id} days={days} />
      {report ? (
        <Report report={report} t={t} locale={locale} />
      ) : (
        <p role="alert">{t('taskFlow.reversed')}</p>
      )}
    </main>
  );
}
