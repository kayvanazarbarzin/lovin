'use client';
// Subtasks and dependencies of the task page (T-569). A subtask opens its own page; a dependency
// the caller cannot see shows no title. New dependencies come from the same board's other cards;
// a cycle is refused by the API (409) and shown in the user's language.
import { Button, Input } from '@lavin/ui';
import Link from 'next/link';
import { useId } from 'react';
import { addDependency, addSubtask, removeDependency } from '../../app/(app)/tasks/[id]/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { ActionForm } from './ActionForm.tsx';
import type { BoardTask } from './board-model.ts';
import type { Dependency } from './task-model.ts';

export function TaskSubtasks(props: {
  taskId: string;
  subtasks: BoardTask[];
  columns: Record<string, string>;
  canCreate: boolean;
}) {
  const t = useT();
  return (
    <section aria-labelledby="task-subtasks" className="flex flex-col gap-3">
      <h2 id="task-subtasks" className="font-semibold">
        {t('tasks.subtasks.title')}
      </h2>
      {props.subtasks.length ? (
        <ul className="flex flex-col gap-1 text-sm">
          {props.subtasks.map((task) => (
            <li key={task.id} className="flex gap-3">
              <Link href={`/tasks/${task.id}`} className="underline">
                <bdi>{task.title}</bdi>
              </Link>
              <bdi className="text-muted">{props.columns[task.column_id] ?? ''}</bdi>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('tasks.subtasks.empty')}</p>
      )}
      {props.canCreate ? (
        <ActionForm
          action={addSubtask.bind(null, props.taskId)}
          label={t('tasks.subtasks.add')}
          className="flex flex-wrap items-end gap-2"
        >
          <Input name="title" label={t('tasks.subtasks.new')} maxLength={300} required />
          <Button type="submit">{t('tasks.subtasks.add')}</Button>
        </ActionForm>
      ) : null}
    </section>
  );
}

function DependencyRow(props: { taskId: string; item: Dependency; canEdit: boolean }) {
  const t = useT();
  const { item } = props;
  const title = item.title ?? t('tasks.dependencies.hidden');
  return (
    <li className="flex items-center gap-3">
      {item.title === null ? (
        <span className="text-muted">{title}</span>
      ) : (
        <Link href={`/tasks/${item.id}`} className="underline">
          <bdi>{title}</bdi>
        </Link>
      )}
      <span className="text-muted">
        {t(item.done ? 'tasks.dependencies.done' : 'tasks.dependencies.open')}
      </span>
      {props.canEdit ? (
        <ActionForm
          action={removeDependency.bind(null, { taskId: props.taskId, dependsOnId: item.id })}
          className="ms-auto"
        >
          <Button type="submit" variant="secondary" size="sm">
            {t('tasks.dependencies.remove', { title })}
          </Button>
        </ActionForm>
      ) : null}
    </li>
  );
}

function DependencyAdd(props: { taskId: string; choices: BoardTask[] }) {
  const t = useT();
  const id = useId();
  return (
    <ActionForm
      action={addDependency.bind(null, props.taskId)}
      label={t('tasks.dependencies.add')}
      className="flex flex-wrap items-end gap-2"
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-medium text-ink">
          {t('tasks.dependencies.choose')}
        </label>
        <select
          id={id}
          name="depends_on_id"
          required
          className="h-10 rounded-control border border-line bg-surface px-3 text-sm text-ink"
        >
          {props.choices.map((card) => (
            <option key={card.id} value={card.id}>
              {card.title}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit">{t('tasks.dependencies.add')}</Button>
    </ActionForm>
  );
}

export function TaskDependencies(props: {
  taskId: string;
  items: Dependency[];
  choices: BoardTask[];
  canEdit: boolean;
}) {
  const t = useT();
  return (
    <section aria-labelledby="task-dependencies" className="flex flex-col gap-3">
      <h2 id="task-dependencies" className="font-semibold">
        {t('tasks.dependencies.title')}
      </h2>
      <p className="text-sm text-muted">{t('tasks.dependencies.hint')}</p>
      {props.items.length ? (
        <ul className="flex flex-col gap-2 text-sm">
          {props.items.map((item) => (
            <DependencyRow
              key={item.id}
              taskId={props.taskId}
              item={item}
              canEdit={props.canEdit}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('tasks.dependencies.empty')}</p>
      )}
      {props.canEdit && props.choices.length ? (
        <DependencyAdd taskId={props.taskId} choices={props.choices} />
      ) : null}
    </section>
  );
}
