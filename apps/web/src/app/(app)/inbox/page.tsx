// Unified inbox (T-210): the server loads the filtered, scoped conversation list, the selected
// conversation (`?c=`) with its thread and the canned replies; the client keeps them live. The AI
// assist panel (T-310) shows for holders of `ai.chat.use` or `ai.tool.execute`.
import type { AssistAccess } from '../../../features/ai/AssistPanel.tsx';
import { ConversationFilters } from '../../../features/inbox/ConversationFilters.tsx';
import {
  filterQuery,
  isUuid,
  readFilters,
  type CannedReply,
  type Conversation,
  type ThreadMessage,
} from '../../../features/inbox/inbox-model.ts';
import { InboxView } from '../../../features/inbox/InboxView.tsx';
import { loadMe, type Me } from '../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../lib/session.ts';
import { loadThread } from './actions.ts';
import { getT } from '../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;
type Session = Awaited<ReturnType<typeof requireSession>>;

async function loadSelected(session: Session, id: string | undefined) {
  if (!isUuid(id)) return { selected: null, messages: [] as ThreadMessage[] };
  const response = await apiFetch(session, `/inbox/conversations/${id}`);
  if (!response.ok) return { selected: null, messages: [] as ThreadMessage[] };
  const selected = (await response.json()) as Conversation;
  return { selected, messages: (await loadThread(id)) ?? [] };
}

async function loadCanned(session: Session): Promise<CannedReply[]> {
  const response = await apiFetch(session, '/inbox/canned-replies');
  return response.ok ? ((await response.json()) as { items: CannedReply[] }).items : [];
}

/** What the assist panel offers; boards only when the agent may create tasks on them. */
async function loadAssist(session: Session, me: Me | null): Promise<AssistAccess | null> {
  const permissions = me?.permissions ?? {};
  const canChat = Boolean(permissions['ai.chat.use']);
  const canAct = Boolean(permissions['ai.tool.execute']);
  if (!canChat && !canAct) return null;
  const listBoards = canAct && permissions['tasks.board.view'];
  const response = listBoards ? await apiFetch(session, '/tasks/boards') : null;
  const boards = response?.ok ? ((await response.json()) as AssistAccess['boards']) : [];
  return { canChat, canAct, boards: boards.map(({ id, name }) => ({ id, name })) };
}

/** Everything the page shows; null when the caller may not view the inbox at all. */
async function loadInbox(params: SearchParams) {
  const filters = readFilters(params);
  const query = filterQuery(filters);
  const selectedId = Array.isArray(params['c']) ? params['c'][0] : params['c'];
  // The open conversation survives the sign-in, like the filters.
  const back = new URLSearchParams(query);
  if (isUuid(selectedId)) back.set('c', selectedId);
  const session = await requireSession(`/inbox${back.size ? `?${back.toString()}` : ''}`);
  const [listResponse, canned, me, chosen] = await Promise.all([
    apiFetch(session, `/inbox/conversations${query ? `?${query}` : ''}`),
    loadCanned(session),
    loadMe(),
    loadSelected(session, selectedId),
  ]);
  if (listResponse.status === 403) return null;
  if (!listResponse.ok) throw new Error(`inbox: ${listResponse.status}`);
  const list = (await listResponse.json()) as { items: Conversation[] };
  const assist = await loadAssist(session, me);
  return { filters, query, list, canned, me, chosen, assist };
}

export default async function InboxPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const t = await getT();
  const inbox = await loadInbox(await searchParams);
  if (!inbox)
    return (
      <main className="p-6">
        <p>{t('inbox.refused.denied')}</p>
      </main>
    );
  const { filters, query, list, canned, me, chosen, assist } = inbox;
  const permissions = me?.permissions ?? {};
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('inbox.title')}</h1>
      <ConversationFilters filters={filters} />
      <InboxView
        key={`${query}|${chosen.selected?.id ?? ''}`}
        conversations={list.items}
        filters={filters}
        query={query}
        selected={chosen.selected}
        messages={chosen.messages}
        canned={canned}
        meId={me?.id}
        canAssign={Boolean(permissions['channels.inbox.assign'])}
        canSend={Boolean(permissions['channels.message.send'])}
        assist={assist}
      />
    </main>
  );
}
