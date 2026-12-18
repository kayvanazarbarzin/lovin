// Head of the task page (T-569): title, the way back to the board, and the card's facts.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Board } from './board-model.ts';
import { nameOf, relatedHref, type TaskDetail } from './task-model.ts';

interface SummaryProps {
  task: TaskDetail;
  board: Board | null;
  t: Translate;
  locale: Locale;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function assigneeOf({ task, t }: SummaryProps) {
  if (!task.assignee_id) return t('tasks.page.unassigned');
  return nameOf(task.people, task.assignee_id) ?? t('tasks.page.colleague');
}

function Facts(props: SummaryProps) {
  const { task, board, t, locale } = props;
  const date = (iso: string | null) =>
    iso ? formatDate(new Date(iso), { locale, withTime: true }) : t('tasks.page.none');
  const column = board?.columns.find((entry) => entry.id === task.column_id)?.name;
  const related = relatedHref(task.related);
  return (
    <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      {column ? (
        <Fact label={t('tasks.page.column')}>
          <bdi>{column}</bdi>
        </Fact>
      ) : null}
      <Fact label={t('tasks.page.priority')}>{formatNumber(task.priority, locale)}</Fact>
      <Fact label={t('tasks.page.due')}>{date(task.due_at)}</Fact>
      <Fact label={t('tasks.page.sla')}>{date(task.sla_due_at)}</Fact>
      <Fact label={t('tasks.page.assignee')}>
        <bdi>{assigneeOf(props)}</bdi>
      </Fact>
      {related ? (
        <Fact label={t('tasks.page.related')}>
          <Link href={related} className="underline">
            {t('tasks.page.relatedOpen')}
          </Link>
        </Fact>
      ) : null}
      {task.parent_id ? (
        <Fact label={t('tasks.page.parent')}>
          <Link href={`/tasks/${task.parent_id}`} className="underline">
            {t('tasks.page.parentOpen')}
          </Link>
        </Fact>
      ) : null}
    </dl>
  );
}

export function TaskSummary(props: SummaryProps) {
  const { task, board, t } = props;
  return (
    <header className="flex flex-col gap-3">
      {board ? (
        <Link href={`/tasks/boards/${board.id}`} className="text-sm underline">
          {t('tasks.page.backToBoard', { board: board.name })}
        </Link>
      ) : null}
      <h1 className="text-xl font-semibold">
        <bdi>{task.title}</bdi>
      </h1>
      {task.end_reason ? (
        <p role="status" className="text-sm text-muted">
          {t(`tasks.page.ended.${task.end_reason}`)}
        </p>
      ) : null}
      <Facts {...props} />
    </header>
  );
}
