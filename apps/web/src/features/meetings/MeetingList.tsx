// A table of meetings (T-574): title (to the meeting page), start, end, the lead or deal, and the
// way in — the room in a new tab while tokens are accepted, else when it opens or that it ended.
import { formatDate, type Locale, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import { joinState, relatedHref, type MeetingSummary } from './meeting-model.ts';

export function JoinLink(props: { meeting: MeetingSummary; t: Translate }) {
  const { meeting, t } = props;
  const state = joinState(meeting);
  if (state === 'ended') return <span className="text-muted">{t('meeting.join.ended')}</span>;
  if (state === 'early') return <span className="text-muted">{t('meeting.join.early')}</span>;
  return (
    <a
      className="underline"
      href={`/meetings/${meeting.id}/join`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {t('meeting.join.action')}
      <span className="sr-only"> {t('meeting.join.newTab')}</span>
    </a>
  );
}

function Row(props: { meeting: MeetingSummary; t: Translate; locale: Locale }) {
  const { meeting, t, locale } = props;
  const when = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  return (
    <tr className="border-t border-line">
      <td className="p-2" dir="auto">
        <Link className="underline" href={`/meetings/${meeting.id}`}>
          {meeting.title}
        </Link>
      </td>
      <td className="p-2">{when(meeting.starts_at)}</td>
      <td className="p-2">{when(meeting.ends_at)}</td>
      <td className="p-2">
        <Link className="underline" href={relatedHref(meeting)}>
          {t(meeting.related_type === 'lead' ? 'meeting.related.lead' : 'meeting.related.deal')}
        </Link>
      </td>
      <td className="p-2">
        <JoinLink meeting={meeting} t={t} />
      </td>
    </tr>
  );
}

export function MeetingList(props: {
  meetings: MeetingSummary[];
  caption: string;
  t: Translate;
  locale: Locale;
}) {
  const { t, locale } = props;
  if (props.meetings.length === 0)
    return <p className="text-sm text-muted">{t('meeting.empty')}</p>;
  return (
    <table className="w-full text-start text-sm">
      <caption className="sr-only">{props.caption}</caption>
      <thead>
        <tr>
          <th scope="col" className="p-2 text-start font-semibold">
            {t('meeting.field.title')}
          </th>
          <th scope="col" className="p-2 text-start font-semibold">
            {t('meeting.field.start')}
          </th>
          <th scope="col" className="p-2 text-start font-semibold">
            {t('meeting.field.end')}
          </th>
          <th scope="col" className="p-2 text-start font-semibold">
            {t('meeting.field.related')}
          </th>
          <th scope="col" className="p-2 text-start font-semibold">
            {t('meeting.field.join')}
          </th>
        </tr>
      </thead>
      <tbody>
        {props.meetings.map((meeting) => (
          <Row key={meeting.id} meeting={meeting} t={t} locale={locale} />
        ))}
      </tbody>
    </table>
  );
}
