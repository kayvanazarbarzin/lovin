'use server';
// BFF actions of the kanban board (T-116). The API decides every move (authz, WIP, BPM outcome,
// form); these only forward with the session's token and return the API's answer.
import type { TaskFormData } from '@lavin/ui';
import type {
  Board,
  BoardTask,
  SavedView,
  Swimlane,
  ViewFilters,
} from '../../../../features/tasks/board-model.ts';
import { apiFetch, currentSession } from '../../../../lib/session.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_BODY = { 'content-type': 'application/json' };

export type MoveOutcome =
  | { ok: true; task: BoardTask }
  | {
      ok: false;
      status: number;
      code: string;
      detail?: string;
      errors?: { path: string; message: string }[];
    };

async function call(path: string, init: RequestInit = {}) {
  const session = await currentSession();
  if (!session) return { status: 401, body: { code: 'AUTHZ_DENIED' } as Record<string, unknown> };
  const response = await apiFetch(session, path, init);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, body };
}

export interface MoveInput {
  taskId: string;
  columnId: string;
  version: number;
  formData?: TaskFormData;
}

export async function moveCard(input: MoveInput): Promise<MoveOutcome> {
  if (!UUID.test(input.taskId) || !UUID.test(input.columnId) || !Number.isInteger(input.version))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const { status, body } = await call(`/tasks/${input.taskId}/transition`, {
    method: 'POST',
    headers: JSON_BODY,
    body: JSON.stringify({
      target_column_id: input.columnId,
      expected_version: input.version,
      ...(input.formData ? { form_data: input.formData } : {}),
    }),
  });
  if (status === 200) return { ok: true, task: body as unknown as BoardTask };
  return {
    ok: false,
    status,
    code: String(body['code'] ?? 'ERROR'),
    ...(typeof body['detail'] === 'string' ? { detail: body['detail'] } : {}),
    ...(Array.isArray(body['errors'])
      ? { errors: body['errors'] as { path: string; message: string }[] }
      : {}),
  };
}

/** The server's board (after a refused move the UI returns to this). */
export async function loadBoard(boardId: string, swimlane?: Swimlane): Promise<Board | null> {
  if (!UUID.test(boardId)) return null;
  const query = swimlane ? `?swimlane=${encodeURIComponent(swimlane)}` : '';
  const { status, body } = await call(`/tasks/boards/${boardId}${query}`);
  return status === 200 ? (body as unknown as Board) : null;
}

export async function saveView(
  boardId: string,
  view: { name: string; swimlane: Swimlane; filters: ViewFilters },
): Promise<SavedView | { code: string }> {
  if (!UUID.test(boardId)) return { code: 'VALIDATION_FAILED' };
  const { status, body } = await call(`/tasks/boards/${boardId}/views`, {
    method: 'POST',
    headers: JSON_BODY,
    body: JSON.stringify(view),
  });
  return status === 201
    ? (body as unknown as SavedView)
    : { code: String(body['code'] ?? 'ERROR') };
}

export async function deleteView(id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const session = await currentSession();
  if (!session) return false;
  const response = await apiFetch(session, `/tasks/views/${id}`, { method: 'DELETE' });
  return response.status === 204;
}
