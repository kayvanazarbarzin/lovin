// The own timeline of a deal (T-579) or a lead (T-610) on its page: creation, edits and a deal's
// stage moves from the audit, a deal's quote and contract versions, meetings, tasks and the calls
// asked for from the page (their status, or once ended how they went), newest first. The server
// filters every item by its own source's permission and scope; older items page with the API cursor.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { StateText } from './DealDocuments.tsx';
import {
  fieldLabels,
  itemHref,
  olderHref,
  type RecordTimelineItem,
  type TimelinePage,
  type TimelineRecord,
} from './record-timeline-model.ts';
import { callText } from './timeline-text.ts';

function Detail(props: { item: RecordTimelineItem; t: Translate; locale: Locale }) {
  const { item, t } = props;
  if (item.type === 'stage')
    return (
      <span>{t('crm.dealTimeline.stage', { from: item.from ?? '—', to: item.to ?? '—' })}</span>
    );
  if (item.type === 'edited') {
    const labels = fieldLabels(item.fields).map((key) => t(key));
    return labels.length > 0 ? (
      <span>{t('crm.dealTimeline.fields', { fields: labels.join('، ') })}</span>
    ) : null;
  }
  if (item.type === 'call') {
    const text = callText(item, t, props.locale);
    return text ? <span className="text-muted">{text}</span> : null;
  }
  if (item.version === undefined) return null;
  return (
    <span className="text-muted">
      {t('crm.dealTimeline.version', { version: formatNumber(item.version, props.locale) })}
      {item.state ? (
        <>
          {' · '}
          <StateText state={item.state} t={t} />
        </>
      ) : null}
    </span>
  );
}

function Summary(props: { href: string | null; text: string | undefined }) {
  if (!props.text) return null;
  return props.href ? (
    <a href={props.href} className="text-brand-700 underline">
      <bdi>{props.text}</bdi>
    </a>
  ) : (
    <bdi>{props.text}</bdi>
  );
}

function Entry(props: {
  record: TimelineRecord;
  item: RecordTimelineItem;
  t: Translate;
  locale: Locale;
}) {
  const { item, t, locale } = props;
  return (
    <li className="flex flex-wrap gap-3 border-b border-line pb-2">
      <span className="font-medium">{t(`crm.dealTimeline.type.${item.type}`)}</span>
      <Summary href={itemHref(props.record, item)} text={item.summary} />
      <Detail item={item} t={t} locale={locale} />
      <time dateTime={item.at} className="text-muted">
        {formatDate(new Date(item.at), { locale, withTime: true })}
      </time>
    </li>
  );
}

const TITLES = { deal: 'crm.dealTimeline.title', lead: 'crm.leadTimeline.title' } as const;
const NONE = { deal: 'crm.dealTimeline.none', lead: 'crm.leadTimeline.none' } as const;

export function RecordTimeline(props: {
  record: TimelineRecord;
  page: TimelinePage;
  t: Translate;
  locale: Locale;
}) {
  const { record, t, locale } = props;
  const { items } = props.page;
  const next = olderHref(record, props.page.next_cursor);
  const title = `${record.kind}-timeline-title`;
  return (
    <section aria-labelledby={title} className="flex flex-col gap-3">
      <h2 id={title}>{t(TITLES[record.kind])}</h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{t(NONE[record.kind])}</p>
      ) : (
        <ol data-testid={`${record.kind}-timeline`} className="flex flex-col gap-2 text-sm">
          {items.map((item) => (
            <Entry
              key={`${item.type}:${item.id}`}
              record={record}
              item={item}
              t={t}
              locale={locale}
            />
          ))}
        </ol>
      )}
      {next ? (
        <a href={next} className="text-sm text-brand-700 underline">
          {t('crm.timeline.more')}
        </a>
      ) : null}
    </section>
  );
}
