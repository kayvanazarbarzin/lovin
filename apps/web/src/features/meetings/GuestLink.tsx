'use client';
// A guest's room link (T-574): issued on request for one invited customer (the API audits it), shown
// to copy and send; it opens only this meeting's room and expires 30 minutes after the end.
import { formatDate } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { guestLink } from '../../app/(app)/meetings/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { MEETING_PROBLEMS, type RoomLink } from './meeting-model.ts';

function LinkBox({ link, name }: { link: RoomLink; name: string }) {
  const t = useT();
  const locale = useLocale();
  const [copied, setCopied] = useState(false);
  const expires = formatDate(new Date(link.expires_at), { locale, withTime: true });
  return (
    <div className="flex flex-col gap-2">
      <Input label={t('meeting.guest.link', { name })} value={link.url} readOnly dir="ltr" />
      <p className="text-xs text-muted">{t('meeting.guest.expires', { date: expires })}</p>
      <div className="flex items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void navigator.clipboard.writeText(link.url).then(() => setCopied(true))}
        >
          {t('meeting.guest.copy')}
        </Button>
        {copied ? (
          <span role="status" className="text-sm text-success-600">
            {t('meeting.guest.copied')}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function GuestLink(props: { meetingId: string; inviteeId: string; name: string }) {
  const t = useT();
  const [link, setLink] = useState<RoomLink | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  if (link) return <LinkBox link={link} name={props.name} />;
  const issue = async () => {
    setBusy(true);
    const outcome = await settled(guestLink(props.meetingId, props.inviteeId));
    setBusy(false);
    if (outcome.ok) setLink(outcome.value);
    else setProblem(t(problemKey(MEETING_PROBLEMS, outcome)));
  };
  return (
    <div className="flex items-center gap-3">
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => void issue()}>
        {t('meeting.guest.issue')}
      </Button>
      {problem ? (
        <span role="status" className="text-sm text-danger-600">
          {problem}
        </span>
      ) : null}
    </div>
  );
}
