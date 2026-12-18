'use client';
// One draggable card (dnd-kit): pointer or keyboard (Space/Enter, arrows) moves it. Its page
// (T-569) opens from a link beside the draggable button, not inside it (no nested controls).
import { useDraggable } from '@dnd-kit/core';
import { formatDate } from '@lavin/i18n';
import Link from 'next/link';
import type { BoardTask } from './board-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const DATE = { month: 'long' } as const;

function CardMeta({ task }: { task: BoardTask }) {
  const t = useT();
  const locale = useLocale();
  const date = (iso: string) => formatDate(new Date(iso), { ...DATE, locale });
  return (
    <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
      <li>{t('tasks.card.priority', { value: task.priority })}</li>
      {task.due_at ? <li>{t('tasks.card.due', { date: date(task.due_at) })}</li> : null}
      {task.sla_due_at ? <li>{t('tasks.card.sla', { date: date(task.sla_due_at) })}</li> : null}
      {task.form ? <li>{t('tasks.card.form')}</li> : null}
    </ul>
  );
}

export function TaskCard({ task, disabled }: { task: BoardTask; disabled: boolean }) {
  const t = useT();
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    disabled,
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  return (
    <li data-testid="task-card" data-task-id={task.id}>
      <div
        ref={setNodeRef}
        style={style}
        className={`rounded-control border border-line bg-surface p-3 shadow-sm focus-visible:outline-2 focus-visible:outline-brand-600 ${
          isDragging ? 'relative z-10 opacity-80 shadow-lg' : ''
        }`}
        {...attributes}
        {...listeners}
      >
        <p className="text-sm font-medium text-ink">
          <bdi>{task.title}</bdi>
        </p>
        <CardMeta task={task} />
      </div>
      <Link
        href={`/tasks/${task.id}`}
        aria-label={t('tasks.card.detailsOf', { title: task.title })}
        className="mt-1 inline-block text-xs text-muted underline"
      >
        {t('tasks.card.details')}
      </Link>
    </li>
  );
}
