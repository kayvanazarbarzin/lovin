'use client';
// Messages of the selected conversation, oldest first. Inbound messages sit at the start side,
// agent replies at the end side; internal notes are marked and never sent to the customer.
import { formatDate, type MessageKey, type Translate } from '@lavin/i18n';
import type { ThreadMessage } from './inbox-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const TIME = { withTime: true, month: 'numeric' } as const;

const STYLE = {
  in: 'self-start border-line bg-surface',
  out: 'self-end border-brand-600 bg-subtle',
  note: 'self-end border-dashed border-muted bg-surface',
} as const;

function authorText(message: ThreadMessage, t: Translate) {
  if (message.direction === 'note') return t('inbox.message.note');
  return t(`inbox.author.${message.author_type}` as MessageKey);
}

function MessageItem({ message }: { message: ThreadMessage }) {
  const t = useT();
  const locale = useLocale();
  return (
    <li
      data-testid="thread-message"
      data-direction={message.direction}
      className={`flex max-w-[80%] flex-col gap-1 rounded-control border p-3 text-sm ${STYLE[message.direction]}`}
    >
      <span className="flex flex-wrap gap-2 text-xs text-muted">
        <span>{authorText(message, t)}</span>
        <time dateTime={message.created_at}>
          {formatDate(new Date(message.created_at), { ...TIME, locale })}
        </time>
        {message.delivery ? (
          <span>{t(`inbox.delivery.${message.delivery}` as MessageKey)}</span>
        ) : null}
      </span>
      {message.subject ? <bdi className="font-medium">{message.subject}</bdi> : null}
      <p dir="auto" className="whitespace-pre-wrap">
        {message.body ?? t('inbox.message.attachment')}
      </p>
    </li>
  );
}

export function ThreadView({ messages }: { messages: ThreadMessage[] }) {
  const t = useT();
  if (messages.length === 0) return <p className="text-sm text-muted">{t('inbox.thread.empty')}</p>;
  return (
    <ol className="flex flex-col gap-3" aria-label={t('inbox.thread')}>
      {messages.map((message) => (
        <MessageItem key={message.id} message={message} />
      ))}
    </ol>
  );
}
