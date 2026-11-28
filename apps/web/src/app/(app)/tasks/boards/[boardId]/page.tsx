// One kanban board: the server loads the board and the user's saved views, the client drags.
import { notFound } from 'next/navigation';
import type { Board, SavedView } from '../../../../../features/tasks/board-model.ts';
import { KanbanBoard } from '../../../../../features/tasks/KanbanBoard.tsx';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function BoardPage({ params }: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await params;
  if (!UUID.test(boardId)) notFound();
  const session = await requireSession(`/tasks/boards/${boardId}`);
  const [boardResponse, viewsResponse, me] = await Promise.all([
    apiFetch(session, `/tasks/boards/${boardId}`),
    apiFetch(session, `/tasks/boards/${boardId}/views`),
    loadMe(),
  ]);
  if (boardResponse.status === 404 || boardResponse.status === 403) notFound();
  if (!boardResponse.ok) throw new Error(`board: ${boardResponse.status}`);
  const board = (await boardResponse.json()) as Board;
  const views = viewsResponse.ok ? ((await viewsResponse.json()) as SavedView[]) : [];
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{board.name}</h1>
      <KanbanBoard initial={board} views={views} {...(me?.id ? { meId: me.id } : {})} />
    </main>
  );
}
