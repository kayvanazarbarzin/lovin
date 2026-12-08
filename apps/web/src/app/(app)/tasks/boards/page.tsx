// Boards the user's tenant has (cards on each are still scope-filtered by the API).
import { notFound } from 'next/navigation';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

export default async function BoardsPage() {
  const t = await getT();
  const session = await requireSession('/tasks/boards');
  const response = await apiFetch(session, '/tasks/boards');
  if (response.status === 403) notFound();
  if (!response.ok) throw new Error(`boards: ${response.status}`);
  const boards = (await response.json()) as { id: string; name: string }[];
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('tasks.boards.title')}</h1>
      {boards.length ? (
        <ul className="flex flex-col gap-2">
          {boards.map((board) => (
            <li key={board.id}>
              <a className="text-brand-700 underline" href={`/tasks/boards/${board.id}`}>
                {board.name}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted">{t('tasks.boards.empty')}</p>
      )}
    </main>
  );
}
