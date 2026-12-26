'use client';
// Optimistic card moves (frontend rules): show the move, ask the API, and on refusal go back to
// the server's board and say why. A card with a user-task form dropped on an outcome column
// first opens its form (T-115); a 422 keeps the form open with the field errors.
import type { MessageKey, Translate } from '@lavin/i18n';
import { problemFieldErrors, type TaskFormData } from '@lavin/ui';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { loadBoard, moveCard, type MoveOutcome } from '../../app/(app)/tasks/boards/actions.ts';
import { answerOr, settled } from '../../lib/settled.ts';
import { problemKey } from '../../lib/problems.ts';
import { findTask, moveTask, upsertTask, type Board, type Swimlane } from './board-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

export interface PendingForm {
  taskId: string;
  columnId: string;
  errors: Record<string, string>;
}

export type Message = { tone: 'error' | 'success'; text: string } | null;

const REFUSALS: Record<string, MessageKey> = {
  blocked_by_dependency: 'tasks.refused.blocked_by_dependency',
  outcome_not_allowed_by_process: 'tasks.refused.outcome_not_allowed_by_process',
  wip_limit_reached: 'tasks.refused.wip_limit_reached',
  no_outcome_for_column: 'tasks.refused.no_outcome_for_column',
  column_not_on_board: 'tasks.refused.column_not_on_board',
  task_ended: 'tasks.refused.task_ended',
};

/** The sentence shown when the server refuses a move. */
export function refusalText(outcome: Exclude<MoveOutcome, { ok: true }>, t: Translate) {
  if (outcome.status === 412) return t('tasks.refused.version');
  if (outcome.status === 404) return t('tasks.refused.notFound');
  if (outcome.status === 422) return t('tasks.refused.form');
  const key = outcome.detail ? REFUSALS[outcome.detail] : undefined;
  return t(key ?? problemKey({}, { code: outcome.code }));
}

interface MoveState {
  board: Board;
  setBoard: Dispatch<SetStateAction<Board>>;
  swimlane: Swimlane;
}

interface Setters {
  setBoard: Dispatch<SetStateAction<Board>>;
  setPendingForm: (value: PendingForm | null) => void;
  setMessage: (value: Message) => void;
}

/** After the API answered: keep the server's card, or return to the server's board and say why. */
async function applyOutcome(
  setters: Setters,
  move: { board: Board; swimlane: Swimlane; taskId: string; columnId: string; form: boolean },
  outcome: MoveOutcome,
  t: Translate,
) {
  const { setBoard, setPendingForm, setMessage } = setters;
  const task = findTask(move.board, move.taskId);
  const column = move.board.columns.find((item) => item.id === move.columnId);
  if (outcome.ok) {
    setPendingForm(null);
    setBoard((current) => upsertTask(current, outcome.task));
    const params = { title: task?.title ?? '', column: column?.name ?? '' };
    setMessage({ tone: 'success', text: t('tasks.board.moved', params) });
    return;
  }
  setBoard((await answerOr(loadBoard(move.board.id, move.swimlane), () => null)) ?? move.board);
  if (outcome.status === 422 && move.form) {
    const errors = problemFieldErrors(outcome.errors);
    setPendingForm({ taskId: move.taskId, columnId: move.columnId, errors });
  } else setPendingForm(null);
  setMessage({ tone: 'error', text: refusalText(outcome, t) });
}

export function useKanbanMoves({ board, setBoard, swimlane }: MoveState) {
  const t = useT();
  const [pendingForm, setPendingForm] = useState<PendingForm | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);

  const commit = async (taskId: string, columnId: string, formData?: TaskFormData) => {
    const task = findTask(board, taskId);
    if (!task) return;
    setBusy(true);
    setBoard((current) => moveTask(current, taskId, columnId));
    const input = { taskId, columnId, version: task.version, ...(formData ? { formData } : {}) };
    const outcome = await settled(moveCard(input));
    setBusy(false);
    const move = { board, swimlane, taskId, columnId, form: formData !== undefined };
    await applyOutcome({ setBoard, setPendingForm, setMessage }, move, outcome, t);
  };

  /** A drop: open the card's form first when the target column completes a user task. */
  const drop = (taskId: string, columnId: string) => {
    const task = findTask(board, taskId);
    const column = board.columns.find((item) => item.id === columnId);
    if (!task || !column || task.column_id === columnId || busy) return;
    if (task.form && column.outcome) setPendingForm({ taskId, columnId, errors: {} });
    else void commit(taskId, columnId);
  };

  return { pendingForm, setPendingForm, message, setMessage, busy, drop, commit };
}
