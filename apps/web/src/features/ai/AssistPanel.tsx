'use client';
// AI assist beside the open inbox conversation (T-310; a region, not an aside: it sits in <main>): insights for holders of `ai.chat.use`,
// the agent and its pending actions for holders of `ai.tool.execute` (hints; the API decides).
import type { ThreadMessage } from '../inbox/inbox-model.ts';
import { AgentBox } from './AgentBox.tsx';
import { Insights } from './Insights.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

export interface AssistAccess {
  canChat: boolean;
  canAct: boolean;
  /** Boards a `create_task` may target (the agent's context). */
  boards: { id: string; name: string }[];
}

export interface AssistPanelProps extends AssistAccess {
  conversationId: string;
  messages: ThreadMessage[];
  onUseReply: (text: string) => void;
}

export function AssistPanel(props: AssistPanelProps) {
  const t = useT();
  return (
    <section
      aria-labelledby="assist-title"
      className="flex flex-col gap-4 rounded-control border border-line bg-surface p-4"
    >
      <h2 id="assist-title" className="font-semibold">
        {t('ai.assist.title')}
      </h2>
      {props.canChat ? (
        <Insights
          conversationId={props.conversationId}
          messages={props.messages}
          onUseReply={props.onUseReply}
        />
      ) : null}
      {props.canAct ? (
        <AgentBox conversationId={props.conversationId} boards={props.boards} />
      ) : null}
    </section>
  );
}
