// Call transcript review queue (T-522, CTI-008; behind `feature.cti.transcription`): transcripts of
// recorded calls in the caller's cti.recording.view scope, those waiting for review first. The list
// carries no text; opening one is audited by the API.
import { formatDate, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import {
  CALL_TRANSCRIPT_STATUSES,
  statusFilter,
  type CallTranscriptSummary,
} from '../../../../features/cti/call-transcript-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const FILTERS = [...CALL_TRANSCRIPT_STATUSES, 'all'] as const;
const HEADINGS = [
  'callTranscript.started',
  'callTranscript.queue',
  'callTranscript.status',
  'callTranscript.updated',
] as const;
const PAGE = 50;
// The API's paging cursor is base64url; anything else in the address is dropped, not forwarded.
const CURSOR = /^[A-Za-z0-9_-]{1,200}$/;

function Row(props: { item: CallTranscriptSummary; t: Translate; when: (iso: string) => string }) {
  const { item, t, when } = props;
  return (
    <tr className="border-t border-line">
      <td className="p-2">
        <Link className="underline" href={`/cti/transcripts/${item.id}`}>
          {when(item.call.started_at)}
        </Link>
      </td>
      <td className="p-2" dir="auto">
        {item.call.queue ?? '—'}
      </td>
      <td className="p-2">{t(`callTranscript.status.${item.status}`)}</td>
      <td className="p-2">{when(item.updated_at)}</td>
    </tr>
  );
}

async function Table({ items, older }: { items: CallTranscriptSummary[]; older: string | null }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  if (items.length === 0) return <p>{t('callTranscript.empty')}</p>;
  const when = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  return (
    <>
      <table className="w-full text-start text-sm">
        <caption className="sr-only">{t('callTranscript.caption')}</caption>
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
            <Row key={item.id} item={item} t={t} when={when} />
          ))}
        </tbody>
      </table>
      {older ? (
        <Link className="text-sm underline" href={older}>
          {t('callTranscript.older')}
        </Link>
      ) : null}
    </>
  );
}

function Filters({ status, t }: { status: string; t: Translate }) {
  return (
    <nav aria-label={t('callTranscript.status')} className="flex flex-wrap gap-3 text-sm">
      {FILTERS.map((filter) => (
        <Link
          key={filter}
          href={`/cti/transcripts?status=${filter}`}
          aria-current={filter === status ? 'page' : undefined}
          className={filter === status ? 'font-semibold underline' : 'underline'}
        >
          {t(`callTranscript.status.${filter}`)}
        </Link>
      ))}
    </nav>
  );
}

export default async function CallTranscriptsPage(props: {
  searchParams: Promise<{ status?: string; cursor?: string }>;
}) {
  const t = await getT();
  const search = await props.searchParams;
  const status = statusFilter(search.status);
  const cursor = search.cursor && CURSOR.test(search.cursor) ? search.cursor : null;
  const session = await requireSession('/cti/transcripts');
  const query = new URLSearchParams({ limit: String(PAGE) });
  if (status !== 'all') query.set('status', status);
  if (cursor) query.set('cursor', cursor);
  const response = await apiFetch(session, `/cti/transcripts?${query.toString()}`);
  if (response.status === 403) return <Forbidden title="callTranscript.title" />;
  if (!response.ok && response.status !== 404) throw new Error(`transcripts: ${response.status}`);
  const page = response.ok
    ? ((await response.json()) as { items: CallTranscriptSummary[]; next_cursor: string | null })
    : null;
  const items = page?.items ?? null;
  const older = page?.next_cursor
    ? `/cti/transcripts?status=${status}&cursor=${encodeURIComponent(page.next_cursor)}`
    : null;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('callTranscript.title')}</h1>
      {items === null ? (
        <p>{t('callTranscript.off')}</p>
      ) : (
        <>
          <p className="text-sm">{t('callTranscript.intro')}</p>
          <Filters status={status} t={t} />
          <Table items={items} older={older} />
        </>
      )}
    </main>
  );
}
