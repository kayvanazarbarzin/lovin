'use client';
// The deal kanban (T-541, SALE-006): stages of the published pipeline (plus stages older versions
// still hold) with the deals in the caller's scope. Drag with pointer or keyboard, or use a card's
// "move to" menu; every move goes through POST /deals/{id}/transitions. Search and "mine only"
// filter the loaded cards.
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import type { Translate } from '@lavin/i18n';
import { useState } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { findCard, visibleDeals, type BoardFilter, type DealBoard } from './deal-model.ts';
import { DealColumnView } from './DealColumnView.tsx';
import { DealMoveDialog } from './DealMoveDialog.tsx';
import { useDealMoves, type BoardMessage } from './useDealMoves.ts';

function announcements(board: DealBoard, t: Translate): Announcements {
  const title = (id: string | number) => findCard(board, String(id))?.title ?? '';
  const column = (id: string | number | undefined) =>
    board.columns.find((item) => item.id === String(id ?? ''))?.name ?? '';
  return {
    onDragStart: ({ active }) => t('tasks.dnd.picked', { title: title(active.id) }),
    onDragOver: ({ active, over }) =>
      t('tasks.dnd.over', { title: title(active.id), column: column(over?.id) }),
    onDragEnd: ({ active, over }) =>
      t('tasks.dnd.dropped', { title: title(active.id), column: column(over?.id) }),
    onDragCancel: ({ active }) => t('tasks.dnd.cancelled', { title: title(active.id) }),
  };
}

function Filters(props: { filter: BoardFilter; onChange: (filter: BoardFilter) => void }) {
  const t = useT();
  const { filter } = props;
  return (
    <div role="search" className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t('crm.search')}
        <input
          type="search"
          name="q"
          autoComplete="off"
          value={filter.q}
          onChange={(event) => props.onChange({ ...filter, q: event.target.value })}
          className="h-10 rounded-control border border-line px-3 text-sm"
        />
      </label>
      <label className="flex h-10 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={filter.mine}
          onChange={(event) => props.onChange({ ...filter, mine: event.target.checked })}
        />
        {t('crm.mine')}
      </label>
    </div>
  );
}

function MessageLine({ message }: { message: BoardMessage }) {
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

interface ColumnsProps {
  board: DealBoard;
  filter: BoardFilter;
  meId?: string;
  disabled: boolean;
  onMove: (dealId: string, stageId: string) => void;
}

function BoardColumns(props: ColumnsProps) {
  const t = useT();
  const { board } = props;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over) props.onMove(String(active.id), String(over.id));
  };
  const stages = board.columns.map(({ id, name }) => ({ id, name }));
  return (
    <DndContext
      sensors={sensors}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements: announcements(board, t),
        screenReaderInstructions: { draggable: t('tasks.dnd.instructions') },
      }}
    >
      <div className="flex gap-3 overflow-x-auto pb-2">
        {board.columns.map((column) => (
          <DealColumnView
            key={column.id}
            column={column}
            cards={visibleDeals(column.deals, props.filter, props.meId)}
            stages={stages}
            disabled={props.disabled}
            onMove={props.onMove}
          />
        ))}
      </div>
    </DndContext>
  );
}

export function DealBoardView(props: { initial: DealBoard; meId?: string; canMove: boolean }) {
  const [board, setBoard] = useState(props.initial);
  const [filter, setFilter] = useState<BoardFilter>({ q: '', mine: false });
  const moves = useDealMoves(board, setBoard);
  return (
    <div className="flex flex-col gap-4">
      <Filters filter={filter} onChange={setFilter} />
      <MessageLine message={moves.message} />
      <BoardColumns
        board={board}
        filter={filter}
        {...(props.meId ? { meId: props.meId } : {})}
        disabled={!props.canMove || moves.busy}
        onMove={moves.drop}
      />
      <DealMoveDialog
        key={moves.pending ? `${moves.pending.dealId}:${moves.pending.need}` : 'none'}
        pending={moves.pending}
        stageName={board.columns.find((column) => column.id === moves.pending?.stageId)?.name ?? ''}
        busy={moves.busy}
        onSubmit={moves.finish}
        onCancel={moves.cancel}
      />
    </div>
  );
}
