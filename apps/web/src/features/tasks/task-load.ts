// Server-side reads of the task page (T-569): the card, and its board for column names and the
// cards a dependency can point at. `null` means the API refused or does not know it (the API
// answers 404 outside the caller's scope).
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import type { Board } from './board-model.ts';
import type { TaskDetail } from './task-model.ts';

async function read<T>(session: Session, path: string): Promise<T | null> {
  const response = await apiFetch(session, path);
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`task page ${path}: ${response.status}`);
  return (await response.json()) as T;
}

export const loadTask = (session: Session, id: string) => read<TaskDetail>(session, `/tasks/${id}`);

export const loadBoard = (session: Session, boardId: string) =>
  read<Board>(session, `/tasks/boards/${boardId}`);
