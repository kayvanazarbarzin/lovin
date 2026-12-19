// Meetings of one lead or deal on its page (T-574): the upcoming ones the caller may join and, with
// meeting.room.create, the new-meeting form (colleagues listed only with crm.lead.assign). Hidden
// when the caller may neither join nor create meetings.
import Link from 'next/link';
import type { Session } from '../../lib/auth/store.ts';
import { getLocale, getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { allows } from '../../lib/navigation.ts';
import { loadAssignees } from '../crm/lead-load.ts';
import { loadMeetings } from './meeting-load.ts';
import { MeetingForm } from './MeetingForm.tsx';
import { MeetingList } from './MeetingList.tsx';
import type { RelatedType } from './meeting-model.ts';

export async function MeetingsSection(props: {
  session: Session;
  related: { type: RelatedType; id: string };
}) {
  const { session, related } = props;
  const [t, locale, me] = await Promise.all([getT(), getLocale(), loadMe()]);
  const permissions = me?.permissions ?? {};
  const canJoin = allows(permissions, 'meeting.room.join');
  const canCreate = allows(permissions, 'meeting.room.create');
  if (!canJoin && !canCreate) return null;
  const [page, people] = await Promise.all([
    canJoin ? loadMeetings(session, { when: 'upcoming', related, limit: 20 }) : null,
    canCreate && allows(permissions, 'crm.lead.assign') ? loadAssignees(session) : [],
  ]);
  return (
    <section aria-labelledby="meetings-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="meetings-heading" className="text-lg font-semibold">
          {t('meeting.section')}
        </h2>
        {canJoin ? (
          <Link className="text-sm underline" href="/meetings">
            {t('meeting.all')}
          </Link>
        ) : null}
      </div>
      {page ? (
        <MeetingList meetings={page.items} caption={t('meeting.section')} t={t} locale={locale} />
      ) : null}
      {canCreate ? <MeetingForm related={related} people={people} /> : null}
    </section>
  );
}
