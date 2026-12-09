// Idea inbox (T-313): ideas in the caller's brand-view scope, filterable by status; new ideas for
// brands in the draft scope, with briefs and library assets to link; "idea → task" opens a card on
// the content board (key `content`), which the page links to; ticked ideas become drafts for one of
// the campaigns the caller can see (batch production, T-323).
import type { Asset } from '../../../../features/content/asset-model.ts';
import type { Brand } from '../../../../features/content/brand-model.ts';
import type { Brief, Idea } from '../../../../features/content/idea-model.ts';
import type { Campaign } from '../../../../features/content/IdeaBatch.tsx';
import { IdeasView } from '../../../../features/content/IdeasView.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { loadMe } from '../../../../lib/me.ts';
import type { Session } from '../../../../lib/auth/store.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;
const STATUSES = ['new', 'converted', 'archived'];

async function items<T>(session: Session, path: string): Promise<T[]> {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as { items: T[] }).items : [];
}

async function contentBoard(session: Session): Promise<string | null> {
  const response = await apiFetch(session, '/tasks/boards');
  if (!response.ok) return null;
  const boards = (await response.json()) as { id: string; key: string }[];
  const board = boards.find((item) => item.key === 'content');
  return board ? `/tasks/boards/${board.id}` : null;
}

export default async function IdeasPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const t = await getT();
  const given = (await searchParams)['status'];
  const status = typeof given === 'string' && STATUSES.includes(given) ? given : '';
  const session = await requireSession(`/content/ideas${status ? `?status=${status}` : ''}`);
  const list = await apiFetch(session, `/ideas${status ? `?status=${status}` : ''}`);
  if (list.status === 403) return <Forbidden title="idea.title" />;
  if (!list.ok) throw new Error(`ideas: ${list.status}`);
  const ideas = ((await list.json()) as { items: Idea[] }).items;
  const [brands, briefs, assets, campaigns, boardHref, me] = await Promise.all([
    items<Brand>(session, '/brands'),
    items<Brief>(session, '/briefs'),
    items<Asset>(session, '/assets'),
    items<Campaign>(session, '/campaigns'),
    contentBoard(session),
    loadMe(),
  ]);
  const permissions = me?.permissions ?? {};
  const can = {
    create: Boolean(permissions['content.draft.create']),
    edit: Boolean(permissions['content.draft.edit']),
    task: Boolean(permissions['tasks.task.create']),
  };
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('idea.title')}</h1>
      <IdeasView {...{ ideas, status, brands, briefs, assets, campaigns, boardHref, can }} />
    </main>
  );
}
