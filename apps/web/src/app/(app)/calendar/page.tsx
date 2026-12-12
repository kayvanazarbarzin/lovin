// Shared Jalali calendar of campaigns and content (T-323, PRD MKT-004/CNT-010): month, week and day
// views and the editorial kanban of `GET /calendar/items` for the shown days (URL `?view&date`, the
// date in Jalali). Each source is scoped by the API; a caller with neither campaign nor draft view
// sees the forbidden page.
import { EditorialCalendar } from '../../../features/calendar/EditorialCalendar.tsx';
import {
  anchorParam,
  daysOf,
  rangeOf,
  readAnchor,
  readMode,
  type CalendarData,
} from '../../../features/calendar/calendar-model.ts';
import { PublishHint } from '../../../features/calendar/PublishHint.tsx';
import { readHintChannel, type PublishSlots } from '../../../features/calendar/publish-hint.ts';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { getLocale, getT, getWeekStart } from '../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../lib/session.ts';
import type { Session } from '../../../lib/auth/store.ts';

export const dynamic = 'force-dynamic';
type SearchParams = Record<string, string | string[] | undefined>;

/** The scheduler's hint; null when off (404), not allowed (403) or failing — the calendar works
 * without it. */
async function publishSlots(session: Session, channel: string) {
  const response = await apiFetch(session, `/marketing/publish-slots?channel=${channel}`);
  return response.ok ? ((await response.json()) as PublishSlots) : null;
}

/** The page's own address for the sign-in round trip, keeping the chosen hint channel. */
function pagePath(base: string, params: SearchParams) {
  return params['hint'] ? `${base}&hint=${readHintChannel(params['hint'])}` : base;
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const t = await getT();
  const params = await searchParams;
  const now = new Date();
  const mode = readMode(params['view']);
  const anchor = readAnchor(params['date'], now);
  const base = `/calendar?view=${mode}&date=${anchorParam(anchor)}`;
  const session = await requireSession(pagePath(base, params));
  const { from, to } = rangeOf(daysOf(mode, anchor, now, await getWeekStart()));
  const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  const response = await apiFetch(session, `/calendar/items?${query.toString()}`);
  if (response.status === 403) return <Forbidden title="calendar.title" />;
  if (!response.ok) throw new Error(`calendar: ${response.status}`);
  const data = (await response.json()) as CalendarData;
  const slots = await publishSlots(session, readHintChannel(params['hint']));
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('calendar.title')}</h1>
      <EditorialCalendar
        mode={mode}
        anchor={anchor}
        now={now.toISOString()}
        data={data}
        key={`${mode}:${anchorParam(anchor)}`}
      />
      {slots && (
        <PublishHint
          data={slots}
          t={t}
          locale={await getLocale()}
          hrefOf={(option) => `${base}&hint=${option}`}
        />
      )}
    </main>
  );
}
