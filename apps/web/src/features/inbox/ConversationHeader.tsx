'use client';
// Header of the selected conversation: channel, owner, SLA, and the assign and tag actions. The
// buttons are hints from /me; the API checks every action (scope, version, closed/merged state).
import { formatDate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { providerLabel } from './ConversationList.tsx';
import type { Conversation } from './inbox-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const TIME = { withTime: true, month: 'numeric' } as const;

export interface HeaderProps {
  conversation: Conversation;
  meId: string | undefined;
  canAssign: boolean;
  canSend: boolean;
  busy: boolean;
  onAssign: (assigneeId: string | null) => void;
  onTags: (tags: string[]) => void;
}

function SlaLine({ conversation }: { conversation: Conversation }) {
  const t = useT();
  const locale = useLocale();
  if (conversation.sla_breached_at)
    return <span className="font-medium text-danger-600">{t('inbox.sla.breached')}</span>;
  if (!conversation.sla_due_at) return null;
  const date = formatDate(new Date(conversation.sla_due_at), { ...TIME, locale });
  return <span>{t('inbox.sla.due', { date })}</span>;
}

function AssignButtons(props: HeaderProps) {
  const t = useT();
  const mine = props.meId !== undefined && props.conversation.assignee_id === props.meId;
  return (
    <div className="flex gap-2">
      {props.meId && !mine ? (
        <Button size="sm" disabled={props.busy} onClick={() => props.onAssign(props.meId ?? null)}>
          {t('inbox.assign.me')}
        </Button>
      ) : null}
      {props.conversation.assignee_id ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={props.busy}
          onClick={() => props.onAssign(null)}
        >
          {t('inbox.assign.clear')}
        </Button>
      ) : null}
    </div>
  );
}

function TagEditor(props: HeaderProps) {
  const t = useT();
  const [text, setText] = useState(props.conversation.tags.join(t('common.listSeparator')));
  const save = () => props.onTags(text.split(/[,،]/u).map((tag) => tag.trim()));
  return (
    <div className="flex items-end gap-2">
      <Input
        label={t('inbox.tags')}
        hint={t('inbox.tags.hint')}
        value={text}
        maxLength={1000}
        onChange={(event) => setText(event.target.value)}
      />
      <Button size="sm" variant="secondary" disabled={props.busy} onClick={save}>
        {t('inbox.tags.save')}
      </Button>
    </div>
  );
}

export function ConversationHeader(props: HeaderProps) {
  const t = useT();
  const { conversation } = props;
  const owner = !conversation.assignee_id
    ? t('inbox.owner.none')
    : conversation.assignee_id === props.meId
      ? t('inbox.owner.me')
      : t('inbox.owner.other');
  return (
    <header className="flex flex-col gap-3 border-b border-line pb-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{providerLabel(conversation.provider, t)}</h2>
        {props.canAssign ? <AssignButtons {...props} /> : null}
      </div>
      <p className="flex flex-wrap gap-3 text-sm text-muted" data-testid="conversation-owner">
        <span>{owner}</span>
        <span>{t(`inbox.handledBy.${conversation.handled_by}`)}</span>
        <SlaLine conversation={conversation} />
      </p>
      {props.canSend ? <TagEditor key={conversation.version} {...props} /> : null}
    </header>
  );
}
