// One meeting (T-574): when, the lead or deal, the way into the room (a new tab), the invitees and,
// with meeting.room.create, a room link for each invited guest. Neither in the caller's scope nor
// invited → the API answers 404 and the page shows "forbidden".
import { formatDate, type Locale, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { GuestLink } from '../../../../features/meetings/GuestLink.tsx';
import { loadMeeting } from '../../../../features/meetings/meeting-load.ts';
import {
  joinMessage,
  joinState,
  relatedHref,
  type Meeting,
} from '../../../../features/meetings/meeting-model.ts';
import { JoinLink } from '../../../../features/meetings/MeetingList.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function Fields({ meeting, t, locale }: { meeting: Meeting; t: Translate; locale: Locale }) {
  const when = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  const related = meeting.related_type === 'lead' ? 'meeting.related.lead' : 'meeting.related.deal';
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
      <dt className="font-semibold">{t('meeting.field.start')}</dt>
      <dd>{when(meeting.starts_at)}</dd>
      <dt className="font-semibold">{t('meeting.field.end')}</dt>
      <dd>{when(meeting.ends_at)}</dd>
      <dt className="font-semibold">{t('meeting.field.related')}</dt>
      <dd>
        <Link className="underline" href={relatedHref(meeting)}>
          {t(related)}
        </Link>
      </dd>
      {meeting.guest_lobby ? (
        <>
          <dt className="font-semibold">{t('meeting.field.lobby')}</dt>
          <dd>{t('meeting.lobbyOn')}</dd>
        </>
      ) : null}
    </dl>
  );
}

function Invitees(props: { meeting: Meeting; guestLinks: boolean; t: Translate }) {
  const { meeting, t } = props;
  if (meeting.invitees.length === 0) return <p className="text-sm">{t('meeting.noInvitees')}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {meeting.invitees.map((invitee) => (
        <li key={invitee.id} className="flex flex-col gap-2 border-t border-line pt-2 text-sm">
          <span>
            <span dir="auto">{invitee.display_name}</span>
            {' · '}
            {t(invitee.kind === 'user' ? 'meeting.kind.user' : 'meeting.kind.customer')}
            {invitee.moderator ? ` · ${t('meeting.moderator')}` : null}
          </span>
          {props.guestLinks && invitee.kind === 'customer' ? (
            <GuestLink meetingId={meeting.id} inviteeId={invitee.id} name={invitee.display_name} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export default async function MeetingPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ join?: string }>;
}) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const problem = joinMessage((await props.searchParams).join);
  const session = await requireSession(`/meetings/${id}`);
  const [meeting, me] = await Promise.all([loadMeeting(session, id), loadMe()]);
  if (!meeting) return <Forbidden title="meeting.title" />;
  const canLink =
    allows(me?.permissions ?? {}, 'meeting.room.create') && joinState(meeting) !== 'ended';
  return (
    <main className="flex max-w-3xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold" dir="auto">
        {meeting.title}
      </h1>
      <Fields meeting={meeting} t={t} locale={locale} />
      {problem ? (
        <p role="alert" className="text-sm text-danger-600">
          {t(problem)}
        </p>
      ) : null}
      <p className="text-sm">
        <JoinLink meeting={meeting} t={t} />
      </p>
      <section aria-labelledby="invitees-heading" className="flex flex-col gap-2">
        <h2 id="invitees-heading" className="text-lg font-semibold">
          {t('meeting.invitees')}
        </h2>
        <Invitees meeting={meeting} guestLinks={canLink} t={t} />
      </section>
    </main>
  );
}
