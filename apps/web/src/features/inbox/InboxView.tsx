'use client';
// The two-panel inbox (owner decision 2026-12-04): the conversation list and the selected
// conversation's thread with its composer. Live updates arrive over SSE; every action goes
// through a BFF server action and the API's answer replaces the local copy.
import { t } from '@lavin/i18n';
import { useCallback, useState } from 'react';
import {
  addNote,
  assignConversation,
  loadThread,
  sendReply,
  tagConversation,
  type ActionOutcome,
} from '../../app/(app)/inbox/actions.ts';
import { Composer } from './Composer.tsx';
import { ConversationHeader } from './ConversationHeader.tsx';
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
import { ThreadView } from './ThreadView.tsx';
import { useInboxStream } from './useInboxStream.ts';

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
    const thread = await loadThread(id);
    if (thread) setMessages(thread);
  }, []);
  return { conversations, selected, messages, apply, reloadThread };
}

/** Runs one action: busy while it runs, then the API's conversation or the refusal's text. */
function useActions(state: ReturnType<typeof useInboxState>) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async (action: () => Promise<ActionOutcome>, done: string, thread = false) => {
    setBusy(true);
    const outcome = await action();
    setBusy(false);
    if (!outcome.ok) {
      setNotice(refusalText(outcome));
      return false;
    }
    state.apply(outcome.conversation);
    if (thread) await state.reloadThread(outcome.conversation.id);
    setNotice(done);
    return true;
  };
  return { busy, notice, run };
}

export function InboxView(props: InboxViewProps) {
  const state = useInboxState(props);
  const { busy, notice, run } = useActions(state);
  const selectedId = state.selected?.id;

  useInboxStream((event: InboxEvent) => {
    state.apply(event.conversation);
    if (event.conversation.id === selectedId && event.message_id)
      void state.reloadThread(event.conversation.id);
  });

  return (
    <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
      <div className="flex flex-col gap-2">
        <ConversationList
          conversations={state.conversations}
          selectedId={selectedId}
          query={props.query}
          meId={props.meId}
        />
      </div>
      <section className="flex min-h-96 flex-col gap-3 rounded-control border border-line bg-surface p-4">
        <p role="status" data-testid="inbox-message" className="text-sm text-muted">
          {notice}
        </p>
        {state.selected ? (
          <SelectedConversation
            {...props}
            conversation={state.selected}
            messages={state.messages}
            busy={busy}
            run={run}
          />
        ) : (
          <p className="text-sm text-muted">{t('inbox.choose')}</p>
        )}
      </section>
    </div>
  );
}

function SelectedConversation(
  props: InboxViewProps & {
    conversation: Conversation;
    busy: boolean;
    run: (action: () => Promise<ActionOutcome>, done: string, thread?: boolean) => Promise<boolean>;
  },
) {
  const { conversation, run } = props;
  const { id, version } = conversation;
  return (
    <>
      <ConversationHeader
        conversation={conversation}
        meId={props.meId}
        canAssign={props.canAssign}
        canSend={props.canSend}
        busy={props.busy}
        onAssign={(assigneeId) =>
          void run(() => assignConversation(id, { assigneeId, version }), t('inbox.assigned'))
        }
        onTags={(tags) =>
          void run(() => tagConversation(id, { tags, version }), t('inbox.tags.saved'))
        }
      />
      <div className="flex-1 overflow-y-auto">
        <ThreadView messages={props.messages} />
      </div>
      {props.canSend ? (
        <Composer
          canned={props.canned}
          busy={props.busy}
          onReply={(text) => run(() => sendReply(id, text), t('inbox.reply.sent'), true)}
          onNote={(text) => run(() => addNote(id, text), t('inbox.note.saved'), true)}
        />
      ) : null}
    </>
  );
}
