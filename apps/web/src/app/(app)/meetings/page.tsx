// Meetings (T-574): the meetings the caller may join — their scope's or ones they are invited to.
// Upcoming (still joinable, earliest first) or past (latest first), 50 per page.
import Link from 'next/link';
import { loadMeetings } from '../../../features/meetings/meeting-load.ts';
import { MeetingList } from '../../../features/meetings/MeetingList.tsx';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../lib/locale.ts';
import { requireSession } from '../../../lib/session.ts';

export const dynamic = 'force-dynamic';
// The API's paging cursor is base64url; anything else in the address is dropped, not forwarded.
const CURSOR = /^[A-Za-z0-9_-]{1,200}$/;

function Tabs(props: { past: boolean; labels: { views: string; upcoming: string; past: string } }) {
  const tab = (href: string, label: string, current: boolean) => (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className={current ? 'font-semibold underline' : 'underline'}
    >
      {label}
    </Link>
  );
  return (
    <nav className="flex gap-4 text-sm" aria-label={props.labels.views}>
      {tab('/meetings', props.labels.upcoming, !props.past)}
      {tab('/meetings?when=past', props.labels.past, props.past)}
    </nav>
  );
}

export default async function MeetingsPage(props: {
  searchParams: Promise<{ when?: string; cursor?: string }>;
}) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const search = await props.searchParams;
  const when = search.when === 'past' ? 'past' : 'upcoming';
  const cursor = search.cursor && CURSOR.test(search.cursor) ? search.cursor : undefined;
  const session = await requireSession(when === 'past' ? '/meetings?when=past' : '/meetings');
  const page = await loadMeetings(session, { when, ...(cursor ? { cursor } : {}) });
  if (!page) return <Forbidden title="meeting.title" />;
  const next = page.next_cursor
    ? `/meetings?when=${when}&cursor=${encodeURIComponent(page.next_cursor)}`
    : null;
  const caption = t(when === 'past' ? 'meeting.past' : 'meeting.upcoming');
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('meeting.title')}</h1>
      <p className="text-sm">{t('meeting.intro')}</p>
      <Tabs
        past={when === 'past'}
        labels={{
          views: t('meeting.views'),
          upcoming: t('meeting.upcoming'),
          past: t('meeting.past'),
        }}
      />
      <MeetingList meetings={page.items} caption={caption} t={t} locale={locale} />
      {next ? (
        <Link className="text-sm underline" href={next}>
          {t('meeting.more')}
        </Link>
      ) : null}
    </main>
  );
}
