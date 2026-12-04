// Unified inbox (T-210): the server loads the filtered, scoped conversation list, the selected
// conversation (`?c=`) with its thread and the canned replies; the client keeps them live.
import { t } from '@lavin/i18n';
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
import { loadMe } from '../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../lib/session.ts';
import { loadThread } from './actions.ts';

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

/** Everything the page shows; null when the caller may not view the inbox at all. */
async function loadInbox(params: SearchParams) {
  const filters = readFilters(params);
  const query = filterQuery(filters);
  const selectedId = Array.isArray(params['c']) ? params['c'][0] : params['c'];
  const session = await requireSession(`/inbox${query ? `?${query}` : ''}`);
  const [listResponse, canned, me, chosen] = await Promise.all([
    apiFetch(session, `/inbox/conversations${query ? `?${query}` : ''}`),
    loadCanned(session),
    loadMe(),
    loadSelected(session, selectedId),
  ]);
  if (listResponse.status === 403) return null;
  if (!listResponse.ok) throw new Error(`inbox: ${listResponse.status}`);
  const list = (await listResponse.json()) as { items: Conversation[] };
  return { filters, query, list, canned, me, chosen };
}

export default async function InboxPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const inbox = await loadInbox(await searchParams);
  if (!inbox)
    return (
      <main className="p-6">
        <p>{t('inbox.refused.denied')}</p>
      </main>
    );
  const { filters, query, list, canned, me, chosen } = inbox;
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
      />
    </main>
  );
}
