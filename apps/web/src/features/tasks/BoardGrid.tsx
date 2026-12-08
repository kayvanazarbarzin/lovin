'use client';
// Columns × swimlanes. Each cell is a drop target of its column; the lane only groups cards.
import { useDroppable } from '@dnd-kit/core';
import type { Translate } from '@lavin/i18n';
import {
  columnFull,
  laneOf,
  lanesOf,
  visibleTasks,
  type Board,
  type BoardColumn,
  type Swimlane,
  type ViewFilters,
} from './board-model.ts';
import { TaskCard } from './TaskCard.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

export interface GridProps {
  board: Board;
  swimlane: Swimlane;
  filters: ViewFilters;
  meId?: string;
  busy: boolean;
}

/** Drop target ids carry the column: `<columnId>::<lane>`. */
export const columnOfTarget = (id: string) => id.split('::')[0] ?? '';

function ColumnHeader({ column }: { column: BoardColumn }) {
  const t = useT();
  const count = column.tasks.length;
  const full = columnFull(column);
  return (
    <div className="flex items-baseline justify-between gap-2 rounded-control bg-subtle px-3 py-2">
      <h2 className="text-sm font-semibold text-ink">{column.name}</h2>
      <span
        className={`text-xs ${full ? 'font-semibold text-danger-600' : 'text-muted'}`}
        title={full ? t('tasks.board.wipFull') : undefined}
      >
        {column.wip_limit === null
          ? t('tasks.board.cards', { count })
          : t('tasks.board.wip', { count, limit: column.wip_limit })}
      </span>
    </div>
  );
}

function Cell(props: GridProps & { column: BoardColumn; lane: string }) {
  const { column, lane, swimlane, filters, meId, busy } = props;
  const { setNodeRef, isOver } = useDroppable({ id: `${column.id}::${lane}` });
  const tasks = visibleTasks(column.tasks, filters, meId).filter(
    (task) => laneOf(task, swimlane) === lane,
  );
  return (
    <ul
      ref={setNodeRef}
      aria-label={column.name}
      data-testid="board-cell"
      data-column-id={column.id}
      className={`flex min-h-24 flex-col gap-2 rounded-control border border-dashed p-2 ${
        isOver ? 'border-brand-600 bg-subtle' : 'border-transparent'
      }`}
    >
      {tasks.map((task) => (
        <TaskCard key={task.id} task={task} disabled={busy} />
      ))}
    </ul>
  );
}

function laneTitle(board: Board, swimlane: Swimlane, lane: string, t: Translate) {
  if (swimlane === 'none') return t('tasks.board.lane.all');
  return lane ? (board.lane_names[lane] ?? lane) : t('tasks.board.lane.none');
}

export function BoardGrid(props: GridProps) {
  const t = useT();
  const { board, swimlane } = props;
  const template = { gridTemplateColumns: `repeat(${board.columns.length}, minmax(14rem, 1fr))` };
  return (
    <div className="overflow-x-auto">
      <div className="grid gap-3" style={template}>
        {board.columns.map((column) => (
          <ColumnHeader key={column.id} column={column} />
        ))}
        {lanesOf(board, swimlane).map((lane) => (
          <section
            key={lane || '-'}
            aria-label={laneTitle(board, swimlane, lane, t)}
            className="contents"
          >
            {swimlane === 'none' ? null : (
              <h3 className="col-span-full pt-2 text-sm font-semibold text-muted">
                <bdi>{laneTitle(board, swimlane, lane, t)}</bdi>
              </h3>
            )}
            {board.columns.map((column) => (
              <Cell key={column.id} {...props} column={column} lane={lane} />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
