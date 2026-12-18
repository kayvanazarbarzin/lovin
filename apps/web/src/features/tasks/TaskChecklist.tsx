'use client';
// Checklist of the task page (T-569): tick or untick a step (its version guards a concurrent
// change), remove a step, add one. Without edit rights the list is read-only; the API decides.
import { formatNumber } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import {
  addChecklistItem,
  removeChecklistItem,
  setChecklistDone,
} from '../../app/(app)/tasks/[id]/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { ActionForm } from './ActionForm.tsx';
import type { ChecklistItem } from './task-model.ts';

function Step({
  taskId,
  item,
  canEdit,
}: {
  taskId: string;
  item: ChecklistItem;
  canEdit: boolean;
}) {
  const t = useT();
  const target = { taskId, itemId: item.id };
  const tick = setChecklistDone.bind(null, { ...target, done: !item.done, version: item.version });
  return (
    <li className="flex items-center gap-3">
      {/* A submit button in the checkbox role: its state is the server's, a press saves the flip. */}
      <ActionForm action={tick}>
        <button
          type="submit"
          role="checkbox"
          aria-checked={item.done}
          aria-label={item.title}
          disabled={!canEdit}
          className="flex size-5 items-center justify-center rounded-sm border border-line bg-surface text-xs text-ink focus-visible:outline-2 focus-visible:outline-focus"
        >
          {item.done ? '✓' : ''}
        </button>
      </ActionForm>
      <bdi className={item.done ? 'text-muted line-through' : ''}>{item.title}</bdi>
      {canEdit ? (
        <ActionForm action={removeChecklistItem.bind(null, target)} className="ms-auto">
          <Button type="submit" variant="secondary" size="sm">
            {t('tasks.checklist.remove', { title: item.title })}
          </Button>
        </ActionForm>
      ) : null}
    </li>
  );
}

export function TaskChecklist(props: { taskId: string; items: ChecklistItem[]; canEdit: boolean }) {
  const t = useT();
  const locale = useLocale();
  const done = props.items.filter((item) => item.done).length;
  return (
    <section aria-labelledby="task-checklist" className="flex flex-col gap-3">
      <h2 id="task-checklist" className="font-semibold">
        {t('tasks.checklist.title')}
      </h2>
      {props.items.length ? (
        <p className="text-sm text-muted">
          {t('tasks.checklist.progress', {
            done: formatNumber(done, locale),
            total: formatNumber(props.items.length, locale),
          })}
        </p>
      ) : (
        <p className="text-sm text-muted">{t('tasks.checklist.empty')}</p>
      )}
      <ul className="flex flex-col gap-2">
        {props.items.map((item) => (
          <Step key={item.id} taskId={props.taskId} item={item} canEdit={props.canEdit} />
        ))}
      </ul>
      {props.canEdit ? (
        <ActionForm
          action={addChecklistItem.bind(null, props.taskId)}
          label={t('tasks.checklist.add')}
          className="flex flex-wrap items-end gap-2"
        >
          <Input name="title" label={t('tasks.checklist.new')} maxLength={200} required />
          <Button type="submit">{t('tasks.checklist.add')}</Button>
        </ActionForm>
      ) : null}
    </section>
  );
}
