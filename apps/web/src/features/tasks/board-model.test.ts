import { describe, expect, it } from 'vitest';
import {
  columnFull,
  lanesOf,
  moveTask,
  upsertTask,
  visibleTasks,
  type Board,
  type BoardTask,
} from './board-model.ts';

const task = (id: string, column: string, extra: Partial<BoardTask> = {}): BoardTask => ({
  id,
  kind: 'standalone',
  title: `کارت ${id}`,
  column_id: column,
  priority: 3,
  due_at: null,
  sla_due_at: null,
  assignee_id: null,
  team_id: null,
  version: 1,
  ...extra,
});

const board: Board = {
  id: 'b',
  name: 'برد',
  swimlane_by: 'none',
  lane_names: {},
  columns: [
    { id: 'todo', name: 'انجام نشده', wip_limit: null, outcome: null, tasks: [task('1', 'todo')] },
    {
      id: 'doing',
      name: 'در حال انجام',
      wip_limit: 1,
      outcome: 'start',
      tasks: [task('2', 'doing', { assignee_id: 'me', team_id: 't1' })],
    },
  ],
};

describe('board model', () => {
  it('moves a card optimistically and ignores stale versions', () => {
    const moved = moveTask(board, '1', 'doing');
    expect(moved.columns[0]?.tasks).toEqual([]);
    expect(moved.columns[1]?.tasks.map((item) => item.id)).toEqual(['2', '1']);
    const stale = upsertTask(
      upsertTask(board, task('2', 'todo', { version: 3 })),
      task('2', 'doing'),
    );
    expect(stale.columns[0]?.tasks.map((item) => item.id)).toEqual(['1', '2']);
  });

  it('takes a card the engine ended off the board, but not for a stale version (T-562)', () => {
    const ended = upsertTask(
      board,
      task('1', 'todo', { version: 2, ended_at: '2026-12-18T08:00:00Z', end_reason: 'cancelled' }),
    );
    expect(ended.columns.flatMap((column) => column.tasks).map((item) => item.id)).toEqual(['2']);
    const stale = upsertTask(
      board,
      task('2', 'doing', { version: 0, ended_at: '2026-12-18T08:00:00Z' }),
    );
    expect(stale.columns[1]?.tasks.map((item) => item.id)).toEqual(['2']);
  });

  it('warns about a full WIP column and filters cards', () => {
    expect(board.columns.map(columnFull)).toEqual([false, true]);
    const all = board.columns.flatMap((column) => column.tasks);
    expect(visibleTasks(all, { mine: true }, 'me').map((item) => item.id)).toEqual(['2']);
    expect(visibleTasks(all, { query: 'کارت ۱' }).length).toBe(0);
    expect(visibleTasks(all, { query: 'کارت 1' }).map((item) => item.id)).toEqual(['1']);
  });

  it('groups cards into swimlanes with the empty lane last', () => {
    expect(lanesOf(board, 'team')).toEqual(['t1', '']);
    expect(lanesOf(board, 'none')).toEqual(['']);
  });
});
