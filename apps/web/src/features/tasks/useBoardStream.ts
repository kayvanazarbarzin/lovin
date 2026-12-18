'use client';
// Live card updates (SSE through the BFF relay). Each event is the current task the caller may
// see; a stale version never overwrites a newer one (`upsertTask`). An ended card (T-562) leaves.
import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { upsertTask, type Board, type BoardTask } from './board-model.ts';

const EVENTS = ['task.created.v1', 'task.transitioned.v1', 'task.ended.v1'];

export function useBoardStream(boardId: string, setBoard: Dispatch<SetStateAction<Board>>) {
  useEffect(() => {
    const source = new EventSource(`/tasks/boards/${boardId}/stream`);
    const receive = (event: MessageEvent<string>) => {
      try {
        const task = JSON.parse(event.data) as BoardTask;
        setBoard((current) => upsertTask(current, task));
      } catch {
        // A malformed line carries no card.
      }
    };
    for (const name of EVENTS) source.addEventListener(name, receive);
    return () => source.close();
  }, [boardId, setBoard]);
}
