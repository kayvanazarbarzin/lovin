'use client';
// The user-task form (T-115) shown before a card enters an outcome column; submitting it sends
// the transition with `form_data`, and server field errors (422) stay on the form.
import { t } from '@lavin/i18n';
import { Dialog, TaskForm, type TaskFormData } from '@lavin/ui';
import { findTask, type Board } from './board-model.ts';
import type { PendingForm } from './useKanbanMoves.ts';

export interface MoveFormDialogProps {
  board: Board;
  pending: PendingForm | null;
  busy: boolean;
  onSubmit: (data: TaskFormData) => void;
  onCancel: () => void;
}

export function MoveFormDialog({ board, pending, busy, onSubmit, onCancel }: MoveFormDialogProps) {
  const task = pending ? findTask(board, pending.taskId) : undefined;
  const column = board.columns.find((item) => item.id === pending?.columnId);
  if (!pending || !task?.form || !column) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onCancel())}
      title={t('tasks.board.formTitle', { title: task.title })}
      description={t('tasks.board.formDescription', { column: column.name })}
    >
      <TaskForm form={task.form} errors={pending.errors} busy={busy} onSubmit={onSubmit} />
    </Dialog>
  );
}
