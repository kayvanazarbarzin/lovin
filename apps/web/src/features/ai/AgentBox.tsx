'use client';
// Ask the agent to do something about the open conversation (T-308 tools). The conversation and the
// chosen board go along as context; a proposed high-risk action waits here for confirm or reject.
import type { Translate } from '@lavin/i18n';
import { useState } from 'react';
import { askAgent, decideAction } from '../../app/(app)/ai/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { ActionItem } from './ActionItem.tsx';
import { AskForm } from './AskForm.tsx';
import { upsertAction, type ActionView, type AgentResult } from './assist-model.ts';
import { problemText } from './problems.ts';
import { useT } from '../shell/LocaleProvider.tsx';

export interface AgentBoxProps {
  conversationId: string;
  boards: { id: string; name: string }[];
}

function answerText(result: AgentResult, t: Translate) {
  if (result.kind === 'reply') return result.text;
  if (result.kind === 'refused') return problemText({ code: result.reason }, t);
  return t('ai.action.proposed');
}

function useAgent(props: AgentBoxProps) {
  const t = useT();
  const [actions, setActions] = useState<ActionView[]>([]);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [boardId, setBoardId] = useState('');
  const ask = async (message: string) => {
    setBusy(true);
    setAnswer(t('ai.assist.working'));
    const conversationId = props.conversationId;
    const outcome = await settled(askAgent({ message, conversationId, boardId: boardId || null }));
    setBusy(false);
    setAnswer(outcome.ok ? answerText(outcome.value, t) : problemText(outcome, t));
    if (!outcome.ok) return false;
    const result = outcome.value;
    if (result.kind === 'action') setActions((list) => upsertAction(list, result.action));
    return true;
  };
  const decide = async (action: ActionView, decision: 'confirm' | 'reject') => {
    setBusy(true);
    const outcome = await settled(decideAction(action.id, decision));
    setBusy(false);
    if (outcome.ok) setActions((list) => upsertAction(list, outcome.value));
    setAnswer(outcome.ok ? t(`ai.action.${decision}ed`) : problemText(outcome, t));
  };
  return { actions, busy, answer, boardId, setBoardId, ask, decide };
}

function ActionList(props: {
  actions: ActionView[];
  busy: boolean;
  onDecide: (action: ActionView, decision: 'confirm' | 'reject') => void;
}) {
  const t = useT();
  if (props.actions.length === 0) return null;
  return (
    <ul aria-label={t('ai.action.list')} className="flex flex-col gap-2">
      {props.actions.map((action) => (
        <ActionItem key={action.id} action={action} busy={props.busy} onDecide={props.onDecide} />
      ))}
    </ul>
  );
}

export function AgentBox(props: AgentBoxProps) {
  const t = useT();
  const agent = useAgent(props);
  const boards = [
    { value: '', label: t('ai.agent.noBoard') },
    ...props.boards.map((board) => ({ value: board.id, label: board.name })),
  ];
  return (
    <div className="flex flex-col gap-3">
      <AskForm
        label={t('ai.agent.ask')}
        submit={t('ai.agent.send')}
        busy={agent.busy}
        maxLength={4_000}
        onAsk={agent.ask}
      >
        {props.boards.length ? (
          <SelectField
            label={t('ai.agent.board')}
            value={agent.boardId}
            options={boards}
            onChange={agent.setBoardId}
          />
        ) : null}
      </AskForm>
      <p role="status" data-testid="ai-agent-answer" dir="auto" className="text-sm">
        {agent.answer}
      </p>
      <ActionList
        actions={agent.actions}
        busy={agent.busy}
        onDecide={(item, decision) => void agent.decide(item, decision)}
      />
    </div>
  );
}
