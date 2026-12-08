'use client';
// Knowledge chat (T-310): each question goes through the BFF stream relay; the answer grows as
// `delta` events arrive and gets its clickable sources with `done`. Earlier turns are sent along.
import { useState } from 'react';
import { AskForm } from './AskForm.tsx';
import { applyEvent, historyOf, type ChatTurn } from './chat-model.ts';
import { problemText } from './problems.ts';
import { readEvents } from './sse.ts';
import { Sources } from './Sources.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

type Update = (turn: ChatTurn) => ChatTurn;

async function streamAnswer(
  input: { csrf: string; question: string; history: ReturnType<typeof historyOf> },
  update: (change: Update) => void,
) {
  const response = await fetch('/ai/chat/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': input.csrf },
    body: JSON.stringify({ question: input.question, history: input.history }),
  }).catch(() => null);
  const isStream = response?.headers.get('content-type')?.startsWith('text/event-stream');
  if (!response?.ok || !isStream || !response.body) {
    const body = (await response?.json().catch(() => ({}))) as { code?: string } | undefined;
    const code = body?.code ?? (response?.status === 403 ? 'AUTHZ_DENIED' : 'ERROR');
    update((turn) => ({ ...turn, pending: false, failed: code }));
    return;
  }
  await readEvents(response.body, (event) => update((turn) => applyEvent(turn, event)));
  update((turn) => (turn.pending ? { ...turn, pending: false } : turn));
}

function useChat(csrf: string) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const busy = turns.some((turn) => turn.pending);
  const update = (change: Update) =>
    setTurns((list) => {
      const last = list.at(-1);
      return last ? [...list.slice(0, -1), change(last)] : list;
    });
  const ask = async (question: string) => {
    const history = historyOf(turns);
    setTurns((list) => [
      ...list,
      { role: 'user', content: question, citations: [] },
      { role: 'assistant', content: '', citations: [], pending: true },
    ]);
    await streamAnswer({ csrf, question, history }, update);
    return true;
  };
  return { turns, busy, ask };
}

function Turn({ turn }: { turn: ChatTurn }) {
  const t = useT();
  const mine = turn.role === 'user';
  return (
    <li
      data-testid={mine ? 'chat-question' : 'chat-answer'}
      aria-busy={turn.pending ? true : undefined}
      className={`flex flex-col gap-2 rounded-control border border-line p-3 ${mine ? 'bg-subtle' : 'bg-surface'}`}
    >
      <p className="text-xs font-medium text-muted">
        {t(mine ? 'ai.chat.you' : 'ai.chat.assistant')}
      </p>
      <p dir="auto" className="whitespace-pre-wrap text-ink">
        {turn.content}
      </p>
      {turn.failed ? (
        <p role="alert" className="text-sm text-danger-600">
          {problemText({ code: turn.failed }, t)}
        </p>
      ) : null}
      {turn.pending ? null : <Sources citations={turn.citations} />}
    </li>
  );
}

export function ChatView({ csrf }: { csrf: string }) {
  const t = useT();
  const { turns, busy, ask } = useChat(csrf);
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {turns.length ? (
        <ol aria-label={t('ai.chat.turns')} className="flex flex-col gap-3">
          {turns.map((turn, index) => (
            <Turn key={index} turn={turn} />
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted">{t('ai.chat.empty')}</p>
      )}
      <p role="status" className="text-sm text-muted">
        {busy ? t('ai.chat.answering') : ''}
      </p>
      <AskForm
        label={t('ai.chat.question')}
        submit={t('ai.chat.ask')}
        busy={busy}
        maxLength={4_000}
        onAsk={ask}
      />
    </div>
  );
}
