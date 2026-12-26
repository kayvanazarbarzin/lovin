'use client';
// The two-panel inbox (owner decision 2026-12-04): the conversation list and the selected
// conversation's thread with its composer, plus the AI assist panel (T-310) when allowed. Live
// updates arrive over SSE; every action goes through a BFF server action and the API's answer
// replaces the local copy.
import { useCallback, useState } from 'react';
import { loadThread, type ActionOutcome } from '../../app/(app)/inbox/actions.ts';
import { answerOr, settled } from '../../lib/settled.ts';
import { AssistPanel, type AssistAccess } from '../ai/AssistPanel.tsx';
import { ConversationList } from './ConversationList.tsx';
import {
  matchesFilters,
  upsertConversation,
  type CannedReply,
  type Conversation,
  type InboxEvent,
  type InboxFilters,
  type ThreadMessage,
} from './inbox-model.ts';
import { refusalText } from './outcome.ts';
import { SelectedConversation } from './SelectedConversation.tsx';
import { useInboxStream } from './useInboxStream.ts';
import { useT } from '../shell/LocaleProvider.tsx';

export interface InboxViewProps {
  conversations: Conversation[];
  filters: InboxFilters;
  query: string;
  selected: Conversation | null;
  messages: ThreadMessage[];
  canned: CannedReply[];
  meId: string | undefined;
  canAssign: boolean;
  canSend: boolean;
  /** Null: the user may use neither AI insights nor agent tools. */
  assist: AssistAccess | null;
}

function useInboxState(props: InboxViewProps) {
  const [conversations, setConversations] = useState(props.conversations);
  const [selected, setSelected] = useState(props.selected);
  const [messages, setMessages] = useState(props.messages);
  const keep = useCallback(
    (conversation: Conversation) => matchesFilters(conversation, props.filters, props.meId),
    [props.filters, props.meId],
  );
  const apply = useCallback(
    (conversation: Conversation) => {
      setConversations((list) => upsertConversation(list, conversation, keep));
      setSelected((current) =>
        current?.id === conversation.id && current.version <= conversation.version
          ? conversation
          : current,
      );
    },
    [keep],
  );
  const reloadThread = useCallback(async (id: string) => {
    const thread = await answerOr(loadThread(id), () => null);
    if (thread) setMessages(thread);
  }, []);
  return { conversations, selected, messages, apply, reloadThread };
}

/** Runs one action: busy while it runs, then the API's conversation or the refusal's text. */
function useActions(state: ReturnType<typeof useInboxState>) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async (action: () => Promise<ActionOutcome>, done: string, thread = false) => {
    setBusy(true);
    const outcome = await settled(action());
    setBusy(false);
    if (!outcome.ok) {
      setNotice(refusalText(outcome, t));
      return false;
    }
    state.apply(outcome.conversation);
    if (thread) await state.reloadThread(outcome.conversation.id);
    setNotice(done);
    return true;
  };
  return { busy, notice, run };
}

/** The AI assist panel of the open conversation, when the user may use it. */
function AssistColumn(props: {
  assist: AssistAccess | null;
  conversationId: string | undefined;
  messages: ThreadMessage[];
  onUseReply: (text: string) => void;
}) {
  const { assist, conversationId } = props;
  if (!assist || !conversationId) return null;
  return (
    <div className="lg:col-span-2 2xl:col-span-1">
      <AssistPanel
        key={conversationId}
        {...assist}
        conversationId={conversationId}
        messages={props.messages}
        onUseReply={props.onUseReply}
      />
    </div>
  );
}

/** Live updates: the API's copy replaces ours; a new message in the open thread reloads it. */
function useLiveInbox(state: ReturnType<typeof useInboxState>) {
  const selectedId = state.selected?.id;
  useInboxStream((event: InboxEvent) => {
    state.apply(event.conversation);
    if (event.conversation.id === selectedId && event.message_id)
      void state.reloadThread(event.conversation.id);
  });
}

export function InboxView(props: InboxViewProps) {
  const t = useT();
  const state = useInboxState(props);
  const { busy, notice, run } = useActions(state);
  const [draft, setDraft] = useState({ text: '', revision: 0 });
  const selected = state.selected;
  useLiveInbox(state);

  return (
    <div className="grid gap-4 lg:grid-cols-[20rem_1fr] 2xl:grid-cols-[20rem_1fr_22rem]">
      <div className="flex flex-col gap-2">
        <ConversationList
          {...{ query: props.query, meId: props.meId }}
          conversations={state.conversations}
          selectedId={selected?.id}
        />
      </div>
      <section className="flex min-h-96 flex-col gap-3 rounded-control border border-line bg-surface p-4">
        <p role="status" data-testid="inbox-message" className="text-sm text-muted">
          {notice}
        </p>
        {selected ? (
          <SelectedConversation
            {...{ ...props, busy, run, draft }}
            conversation={selected}
            messages={state.messages}
          />
        ) : (
          <p className="text-sm text-muted">{t('inbox.choose')}</p>
        )}
      </section>
      <AssistColumn
        assist={props.assist}
        conversationId={selected?.id}
        messages={state.messages}
        onUseReply={(text) => setDraft((current) => ({ text, revision: current.revision + 1 }))}
      />
    </div>
  );
}
