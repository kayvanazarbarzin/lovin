// Pure kanban state (T-116): the server board, optimistic moves, filters and swimlanes. The API
// decides every move; the UI only shows a move early and returns to the server state on refusal.
import type { TaskFormSpec } from '@lavin/ui';

export type Swimlane = 'team' | 'campaign' | 'account' | 'assignee' | 'none';
export const SWIMLANES: readonly Swimlane[] = ['none', 'team', 'assignee', 'campaign', 'account'];

export interface BoardTask {
  id: string;
  kind: 'standalone' | 'bpm';
  title: string;
  column_id: string;
  priority: number;
  due_at: string | null;
  sla_due_at: string | null;
  assignee_id: string | null;
  team_id: string | null;
  related?: { type: string; id: string };
  form?: TaskFormSpec;
  /** Set when the engine ended the BPM task off the board (T-562): the card leaves the board. */
  ended_at?: string;
  end_reason?: 'completed' | 'cancelled';
  version: number;
}

export interface BoardColumn {
  id: string;
  name: string;
  wip_limit: number | null;
  outcome: string | null;
  tasks: BoardTask[];
}

export interface Board {
  id: string;
  name: string;
  swimlane_by: Swimlane;
  /** Team and assignee names by id (swimlane headings). */
  lane_names: Record<string, string>;
  columns: BoardColumn[];
}

export interface ViewFilters {
  query?: string;
  mine?: boolean;
}

export interface SavedView {
  id: string;
  name: string;
  swimlane: Swimlane;
  filters: ViewFilters;
}

export const findTask = (board: Board, id: string) =>
  board.columns.flatMap((column) => column.tasks).find((task) => task.id === id);

/** Puts `task` (new or changed) into its column, or takes it off the board once ended; a stale
 * version never replaces a newer one. */
export function upsertTask(board: Board, task: BoardTask): Board {
  const current = findTask(board, task.id);
  if (current && current.version > task.version) return board;
  const placed = task.ended_at ? undefined : task.column_id;
  return {
    ...board,
    columns: board.columns.map((column) => {
      const others = column.tasks.filter((item) => item.id !== task.id);
      return { ...column, tasks: column.id === placed ? [...others, task] : others };
    }),
  };
}

/** The optimistic move: the card shows in the target column until the server answers. */
export function moveTask(board: Board, taskId: string, columnId: string): Board {
  const task = findTask(board, taskId);
  return task ? upsertTask(board, { ...task, column_id: columnId }) : board;
}

/** The WIP limit is full (the server refuses with 409 too; this only warns early). */
export function columnFull(column: BoardColumn): boolean {
  return column.wip_limit !== null && column.tasks.length >= column.wip_limit;
}

export function visibleTasks(tasks: BoardTask[], filters: ViewFilters, meId?: string) {
  const query = filters.query?.trim().toLowerCase();
  return tasks.filter(
    (task) =>
      (!query || task.title.toLowerCase().includes(query)) &&
      (!filters.mine || (meId !== undefined && task.assignee_id === meId)),
  );
}

/** The swimlane a card belongs to; '' = the lane of cards without a value. */
export function laneOf(task: BoardTask, swimlane: Swimlane): string {
  if (swimlane === 'team') return task.team_id ?? '';
  if (swimlane === 'assignee') return task.assignee_id ?? '';
  if (swimlane === 'campaign' || swimlane === 'account')
    return task.related?.type === swimlane ? task.related.id : '';
  return '';
}

/** Lane keys in first-seen order, the empty lane last. */
export function lanesOf(board: Board, swimlane: Swimlane): string[] {
  const keys = new Set(
    board.columns.flatMap((column) => column.tasks.map((task) => laneOf(task, swimlane))),
  );
  const named = [...keys].filter(Boolean);
  return keys.has('') || !named.length ? [...named, ''] : named;
}
