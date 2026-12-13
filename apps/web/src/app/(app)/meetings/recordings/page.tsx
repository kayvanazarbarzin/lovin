// Meeting recordings (T-543, E17; behind `feature.meetings.recording`): recordings of meetings in
// the caller's meeting.recording.view scope, newest first, with when each is removed. A download
// goes through this app's relay route; the API decrypts the file and records every download.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const HEADINGS = [
  'meetingRecording.meeting',
  'meetingRecording.recordedAt',
  'meetingRecording.size',
  'meetingRecording.retainUntil',
  'meetingRecording.file',
] as const;
const PAGE = 50;
// The API's paging cursor is base64url; anything else in the address is dropped, not forwarded.
const CURSOR = /^[A-Za-z0-9_-]{1,200}$/;

interface MeetingRecording {
  id: string;
  meeting_title: string;
  recorded_at: string;
  retain_until: string;
  size_bytes: number;
}

const megabytes = (bytes: number, locale: Locale) =>
  formatNumber(Math.max(0.1, Math.round(bytes / 104_857.6) / 10), locale);

function Row(props: { item: MeetingRecording; t: Translate; locale: Locale }) {
  const { item, t, locale } = props;
  const when = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  return (
    <tr className="border-t border-line">
      <td className="p-2" dir="auto">
        {item.meeting_title}
      </td>
      <td className="p-2">{when(item.recorded_at)}</td>
      <td className="p-2">
        {t('meetingRecording.megabytes', { size: megabytes(item.size_bytes, locale) })}
      </td>
      <td className="p-2">{formatDate(new Date(item.retain_until), { locale })}</td>
      <td className="p-2">
        <a className="underline" href={`/meetings/recordings/${item.id}/file`} download>
          {t('meetingRecording.download')}
        </a>
      </td>
    </tr>
  );
}

async function Table({ items, older }: { items: MeetingRecording[]; older: string | null }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  if (items.length === 0) return <p>{t('meetingRecording.empty')}</p>;
  return (
    <>
      <table className="w-full text-start text-sm">
        <caption className="sr-only">{t('meetingRecording.caption')}</caption>
        <thead>
          <tr>
            {HEADINGS.map((key) => (
              <th key={key} scope="col" className="p-2 text-start font-semibold">
                {t(key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <Row key={item.id} item={item} t={t} locale={locale} />
          ))}
        </tbody>
      </table>
      {older ? (
        <Link className="text-sm underline" href={older}>
          {t('meetingRecording.older')}
        </Link>
      ) : null}
    </>
  );
}

export default async function MeetingRecordingsPage(props: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const t = await getT();
  const search = await props.searchParams;
  const cursor = search.cursor && CURSOR.test(search.cursor) ? search.cursor : null;
  const session = await requireSession('/meetings/recordings');
  const query = new URLSearchParams({ limit: String(PAGE) });
  if (cursor) query.set('cursor', cursor);
  const response = await apiFetch(session, `/meetings/recordings?${query.toString()}`);
  if (response.status === 403) return <Forbidden title="meetingRecording.title" />;
  if (!response.ok && response.status !== 404) throw new Error(`recordings: ${response.status}`);
  const page = response.ok
    ? ((await response.json()) as { items: MeetingRecording[]; next_cursor: string | null })
    : null;
  const older = page?.next_cursor
    ? `/meetings/recordings?cursor=${encodeURIComponent(page.next_cursor)}`
    : null;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('meetingRecording.title')}</h1>
      {page === null ? (
        <p>{t('meetingRecording.off')}</p>
      ) : (
        <>
          <p className="text-sm">{t('meetingRecording.intro')}</p>
          <Table items={page.items} older={older} />
        </>
      )}
    </main>
  );
}
