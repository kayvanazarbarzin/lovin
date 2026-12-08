'use client';
// The conversation list panel: newest activity first; a link per conversation keeps the filters.
import { formatDate, type MessageKey, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import type { Conversation } from './inbox-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const TIME = { withTime: true, month: 'numeric' } as const;

export function providerLabel(provider: string, t: Translate): string {
  return t(`inbox.provider.${provider}` as MessageKey);
}

function ownerText(conversation: Conversation, meId: string | undefined, t: Translate) {
  if (!conversation.assignee_id) return t('inbox.owner.none');
  return conversation.assignee_id === meId ? t('inbox.owner.me') : t('inbox.owner.other');
}

function ConversationItem(props: {
  conversation: Conversation;
  href: string;
  selected: boolean;
  meId: string | undefined;
}) {
  const t = useT();
  const locale = useLocale();
  const { conversation } = props;
  return (
    <li>
      <Link
        href={props.href}
        aria-current={props.selected ? 'page' : undefined}
        data-testid="conversation-item"
        data-conversation-id={conversation.id}
        className={`flex flex-col gap-1 rounded-control border p-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
          props.selected ? 'border-brand-600 bg-subtle' : 'border-line bg-surface hover:bg-subtle'
        }`}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="font-medium">{providerLabel(conversation.provider, t)}</span>
          {conversation.last_message_at ? (
            <time dateTime={conversation.last_message_at} className="text-xs text-muted">
              {formatDate(new Date(conversation.last_message_at), { ...TIME, locale })}
            </time>
          ) : null}
        </span>
        <ItemMeta conversation={conversation} meId={props.meId} />
      </Link>
    </li>
  );
}

function ItemMeta({
  conversation,
  meId,
}: {
  conversation: Conversation;
  meId: string | undefined;
}) {
  const t = useT();
  return (
    <span className="flex flex-wrap gap-2 text-xs text-muted">
      <span>{ownerText(conversation, meId, t)}</span>
      <span>{t(`inbox.handledBy.${conversation.handled_by}`)}</span>
      {conversation.sla_breached_at ? (
        <span className="font-medium text-danger-600">{t('inbox.sla.breached')}</span>
      ) : null}
      {conversation.tags.map((tag) => (
        <bdi key={tag} className="rounded bg-subtle px-1">
          {tag}
        </bdi>
      ))}
    </span>
  );
}

export function ConversationList(props: {
  conversations: Conversation[];
  selectedId: string | undefined;
  query: string;
  meId: string | undefined;
}) {
  const t = useT();
  if (props.conversations.length === 0)
    return <p className="text-sm text-muted">{t('inbox.empty')}</p>;
  const prefix = props.query ? `?${props.query}&` : '?';
  return (
    <ul className="flex flex-col gap-2" aria-label={t('inbox.list')}>
      {props.conversations.map((conversation) => (
        <ConversationItem
          key={conversation.id}
          conversation={conversation}
          href={`/inbox${prefix}c=${conversation.id}`}
          selected={conversation.id === props.selectedId}
          meId={props.meId}
        />
      ))}
    </ul>
  );
}
