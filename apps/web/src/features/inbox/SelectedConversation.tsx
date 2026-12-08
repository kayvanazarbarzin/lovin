'use client';
// The open conversation: header (assign, tags), thread and — for senders — the reply composer,
// which the assist panel can prefill with a suggested reply.
import {
  addNote,
  assignConversation,
  sendReply,
  tagConversation,
  type ActionOutcome,
} from '../../app/(app)/inbox/actions.ts';
import { Composer } from './Composer.tsx';
import { ConversationHeader } from './ConversationHeader.tsx';
import type { CannedReply, Conversation, ThreadMessage } from './inbox-model.ts';
import { ThreadView } from './ThreadView.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

export interface SelectedProps {
  conversation: Conversation;
  messages: ThreadMessage[];
  canned: CannedReply[];
  meId: string | undefined;
  canAssign: boolean;
  canSend: boolean;
  busy: boolean;
  /** Text the assist panel put into the reply box; a new revision refills it. */
  draft: { text: string; revision: number };
  run: (action: () => Promise<ActionOutcome>, done: string, thread?: boolean) => Promise<boolean>;
}

export function SelectedConversation(props: SelectedProps) {
  const t = useT();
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
          key={props.draft.revision}
          initialText={props.draft.text}
          canned={props.canned}
          busy={props.busy}
          onReply={(text) => run(() => sendReply(id, text), t('inbox.reply.sent'), true)}
          onNote={(text) => run(() => addNote(id, text), t('inbox.note.saved'), true)}
        />
      ) : null}
    </>
  );
}
