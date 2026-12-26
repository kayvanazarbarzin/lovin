'use client';
// Kanban board (T-116, E08.F5): dnd-kit drag (pointer + keyboard), optimistic moves through
// POST /tasks/{id}/transition, live SSE updates, swimlanes, filters and saved views.
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import { useState } from 'react';
import { deleteView, loadBoard, saveView } from '../../app/(app)/tasks/boards/actions.ts';
import { answerOr, settled } from '../../lib/settled.ts';
import { LOST_PROBLEMS, problemKey } from '../../lib/problems.ts';
import {
  findTask,
  type Board,
  type SavedView,
  type Swimlane,
  type ViewFilters,
} from './board-model.ts';
import { BoardGrid, columnOfTarget, type GridProps } from './BoardGrid.tsx';
import { BoardToolbar } from './BoardToolbar.tsx';
import { MoveFormDialog } from './MoveFormDialog.tsx';
import { useBoardStream } from './useBoardStream.ts';
import { useKanbanMoves, type Message } from './useKanbanMoves.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Translate } from '@lavin/i18n';

export interface KanbanBoardProps {
  initial: Board;
  views: SavedView[];
  meId?: string;
}

function announcements(board: Board, t: Translate): Announcements {
  const title = (id: string | number) => findTask(board, String(id))?.title ?? '';
  const column = (id: string | number | undefined) =>
    board.columns.find((item) => item.id === columnOfTarget(String(id ?? '')))?.name ?? '';
  return {
    onDragStart: ({ active }) => t('tasks.dnd.picked', { title: title(active.id) }),
    onDragOver: ({ active, over }) =>
      t('tasks.dnd.over', { title: title(active.id), column: column(over?.id) }),
    onDragEnd: ({ active, over }) =>
      t('tasks.dnd.dropped', { title: title(active.id), column: column(over?.id) }),
    onDragCancel: ({ active }) => t('tasks.dnd.cancelled', { title: title(active.id) }),
  };
}

function MessageLine({ message }: { message: Message }) {
  return (
    <p
      role={message?.tone === 'error' ? 'alert' : 'status'}
      data-testid="board-message"
      className={`min-h-6 text-sm ${message?.tone === 'error' ? 'text-danger-600' : 'text-success-600'}`}
    >
      {message?.text}
    </p>
  );
}

function useSavedViews(boardId: string, initial: SavedView[], apply: (view?: SavedView) => void) {
  const [views, setViews] = useState(initial);
  const [viewId, setViewId] = useState('');
  return {
    views,
    viewId,
    select: (id: string) => {
      setViewId(id);
      apply(views.find((view) => view.id === id));
    },
    /** The key of what went wrong, if anything; the same for `remove`. */
    save: async (name: string, view: Omit<SavedView, 'id' | 'name'>) => {
      const saved = await settled(saveView(boardId, { name, ...view }));
      if (!('id' in saved)) return LOST_PROBLEMS[saved.code] ?? 'tasks.board.view.taken';
      setViews((current) => [...current, saved]);
      setViewId(saved.id);
      return undefined;
    },
    remove: async () => {
      const removed = await settled(deleteView(viewId));
      if (typeof removed === 'object') return problemKey({}, removed);
      if (!removed) return 'common.error';
      setViews((current) => current.filter((view) => view.id !== viewId));
      setViewId('');
      return undefined;
    },
  };
}

type Moves = ReturnType<typeof useKanbanMoves>;

function DraggableGrid(props: GridProps & { moves: Moves }) {
  const t = useT();
  const { moves, ...grid } = props;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over) moves.drop(String(active.id), columnOfTarget(String(over.id)));
  };
  return (
    <DndContext
      sensors={sensors}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements: announcements(grid.board, t),
        screenReaderInstructions: { draggable: t('tasks.dnd.instructions') },
      }}
    >
      <BoardGrid {...grid} />
    </DndContext>
  );
}

function FormStep({ board, moves }: { board: Board; moves: Moves }) {
  return (
    <MoveFormDialog
      board={board}
      pending={moves.pendingForm}
      busy={moves.busy}
      onSubmit={(data) => {
        const pending = moves.pendingForm;
        if (pending) void moves.commit(pending.taskId, pending.columnId, data);
      }}
      onCancel={() => moves.setPendingForm(null)}
    />
  );
}

function useBoardState(initial: Board, initialViews: SavedView[]) {
  const t = useT();
  const [board, setBoard] = useState(initial);
  const [swimlane, setSwimlane] = useState(initial.swimlane_by);
  const [filters, setFilters] = useState<ViewFilters>({});
  const moves = useKanbanMoves({ board, setBoard, swimlane });
  useBoardStream(board.id, setBoard);
  const saved = useSavedViews(board.id, initialViews, (view) => {
    setSwimlane(view?.swimlane ?? initial.swimlane_by);
    setFilters(view?.filters ?? {});
  });
  const changeSwimlane = async (value: Swimlane) => {
    setSwimlane(value);
    const fresh = await answerOr(loadBoard(board.id, value), () => null);
    if (fresh) setBoard(fresh);
  };
  const saveCurrentView = async (name: string) => {
    const problem = await saved.save(name, { swimlane, filters });
    if (problem) moves.setMessage({ tone: 'error', text: t(problem) });
    return !problem;
  };
  const deleteCurrentView = async () => {
    const problem = await saved.remove();
    if (problem) moves.setMessage({ tone: 'error', text: t(problem) });
  };
  const act = { setFilters, changeSwimlane, saveCurrentView, deleteCurrentView };
  return { board, swimlane, filters, moves, saved, ...act };
}

export function KanbanBoard({ initial, views, meId }: KanbanBoardProps) {
  const state = useBoardState(initial, views);
  const { board, swimlane, filters, moves, saved } = state;
  return (
    <div className="flex flex-col gap-4">
      <BoardToolbar
        swimlane={swimlane}
        filters={filters}
        views={saved.views}
        viewId={saved.viewId}
        onSwimlane={(value) => void state.changeSwimlane(value)}
        onFilters={state.setFilters}
        onView={saved.select}
        onSaveView={state.saveCurrentView}
        onDeleteView={() => void state.deleteCurrentView()}
      />
      <MessageLine message={moves.message} />
      <DraggableGrid
        board={board}
        swimlane={swimlane}
        filters={filters}
        busy={moves.busy}
        moves={moves}
        {...(meId ? { meId } : {})}
      />
      <FormStep board={board} moves={moves} />
    </div>
  );
}
