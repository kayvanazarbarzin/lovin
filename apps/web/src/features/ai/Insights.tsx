'use client';
// Assist on the open conversation: summary, suggested next action and a suggested reply grounded in
// the knowledge base (with its sources), which the agent can copy into the reply box.
import { type MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { aboutConversation, suggestReply } from '../../app/(app)/ai/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { settled } from '../../lib/settled.ts';
import type { ThreadMessage } from '../inbox/inbox-model.ts';
import { replyRequest, type ReplyResult } from './assist-model.ts';
import { problemText } from './problems.ts';
import { Sources } from './Sources.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

export interface InsightsProps {
  conversationId: string;
  messages: ThreadMessage[];
  onUseReply: (text: string) => void;
}

interface Found {
  summary?: string;
  next?: string;
  reply?: ReplyResult;
}

function Result(props: { title: MessageKey; testId: string; text: string }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-1 rounded-control bg-subtle p-3 text-sm">
      <h3>{t(props.title)}</h3>
      <p data-testid={props.testId} dir="auto" className="whitespace-pre-wrap">
        {props.text}
      </p>
    </section>
  );
}

function useInsights(props: InsightsProps) {
  const t = useT();
  const [found, setFound] = useState<Found>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async <T,>(call: () => Promise<Outcome<T>>, keep: (value: T) => Found) => {
    setBusy(true);
    setNotice(t('ai.assist.working'));
    const outcome = await settled(call());
    setBusy(false);
    setNotice(outcome.ok ? '' : problemText(outcome, t));
    if (outcome.ok) setFound((current) => ({ ...current, ...keep(outcome.value) }));
  };
  const { conversationId: id } = props;
  const request = replyRequest(props.messages);
  return {
    found,
    busy,
    notice,
    canSuggest: request !== null,
    summarize: () =>
      run(
        () => aboutConversation('summarize', id),
        (value) => ({ summary: value.text }),
      ),
    nextAction: () =>
      run(
        () => aboutConversation('next-action', id),
        (value) => ({ next: value.text }),
      ),
    suggest: () =>
      request &&
      run(
        () => suggestReply(request),
        (reply) => ({ reply }),
      ),
  };
}

function InsightButtons({ insights }: { insights: ReturnType<typeof useInsights> }) {
  const t = useT();
  const buttons = [
    { label: 'ai.assist.summarize', run: insights.summarize, enabled: true },
    { label: 'ai.assist.nextAction', run: insights.nextAction, enabled: true },
    { label: 'ai.assist.suggest', run: insights.suggest, enabled: insights.canSuggest },
  ] as const;
  return (
    <div className="flex flex-wrap gap-2">
      {buttons.map((button) => (
        <Button
          key={button.label}
          size="sm"
          variant="secondary"
          disabled={insights.busy || !button.enabled}
          onClick={() => void button.run()}
        >
          {t(button.label)}
        </Button>
      ))}
    </div>
  );
}

export function Insights(props: InsightsProps) {
  const insights = useInsights(props);
  const { found } = insights;
  return (
    <div className="flex flex-col gap-3">
      <InsightButtons insights={insights} />
      <p role="status" className="text-sm text-muted">
        {insights.notice}
      </p>
      {found.summary ? (
        <Result title="ai.assist.summary" testId="ai-summary" text={found.summary} />
      ) : null}
      {found.next ? (
        <Result title="ai.assist.next" testId="ai-next-action" text={found.next} />
      ) : null}
      {found.reply ? <Suggestion reply={found.reply} onUse={props.onUseReply} /> : null}
    </div>
  );
}

function Suggestion({ reply, onUse }: { reply: ReplyResult; onUse: (text: string) => void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      <Result title="ai.assist.suggestion" testId="ai-suggestion" text={reply.answer} />
      <Sources citations={reply.citations} />
      {reply.grounded ? (
        <div>
          <Button size="sm" onClick={() => onUse(reply.answer)}>
            {t('ai.assist.useReply')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
