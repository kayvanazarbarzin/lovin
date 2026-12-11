// Parts of the account and contact pages (T-539): the record's fields and the contact's 360
// timeline. Every item of the timeline is filtered by its own source's scope on the server.
import { formatDate, type Locale, type MessageKey, type Translate } from '@lavin/i18n';
import { Bidi } from '@lavin/ui';
import type { TimelineItem } from './load.ts';
import { FIELDS, LTR_FIELDS, type CrmKind, type CrmRecord, type Shown } from './model.ts';

export function RecordHeader(props: { kind: CrmKind; record: CrmRecord; t: Translate }) {
  return (
    <header className="flex flex-col gap-1">
      <a href={`/crm/${props.kind}`} className="text-sm text-brand-700 underline">
        {props.t(`crm.${props.kind}.back`)}
      </a>
      <h1 className="text-xl font-semibold">
        <bdi>{props.record.name ?? '—'}</bdi>
      </h1>
    </header>
  );
}

function AccountRow(props: { account: { id: string; name: string } | null; t: Translate }) {
  return (
    <div className="contents">
      <dt className="text-muted">{props.t('crm.field.account_id')}</dt>
      <dd>
        {props.account ? (
          <a href={`/crm/accounts/${props.account.id}`} className="text-brand-700 underline">
            <bdi>{props.account.name}</bdi>
          </a>
        ) : (
          '—'
        )}
      </dd>
    </div>
  );
}

/** The record's visible fields; `account` is the linked account's name and id, when readable. */
export function RecordFields(props: {
  kind: CrmKind;
  record: CrmRecord;
  account?: { id: string; name: string } | null;
  /** What a field shows instead of its stored value (labels of list keys, T-536). */
  shown?: Shown;
  t: Translate;
  locale: Locale;
}) {
  const { record, t } = props;
  const shown = props.shown ?? {};
  const fields = FIELDS[props.kind].filter((field) => field !== 'name' && field !== 'account_id');
  return (
    <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      {fields.map((field) => (
        <div key={field} className="contents">
          <dt className="text-muted">{t(`crm.field.${field}`)}</dt>
          <dd>
            {LTR_FIELDS.has(field) ? (
              <Bidi dir="ltr">{record[field] ?? '—'}</Bidi>
            ) : (
              <bdi>{shown[field] ?? record[field] ?? '—'}</bdi>
            )}
          </dd>
        </div>
      ))}
      {props.kind === 'contacts' ? <AccountRow account={props.account ?? null} t={t} /> : null}
      <div className="contents">
        <dt className="text-muted">{t('crm.field.created_at')}</dt>
        <dd>{formatDate(new Date(record.created_at), { locale: props.locale })}</dd>
      </div>
    </dl>
  );
}

const TYPES = new Set([
  'message',
  'call',
  'deal',
  'task',
  'case',
  'contract',
  'consent',
  'activity',
  'content',
  'meeting',
]);
const typeKey = (type: string): MessageKey =>
  TYPES.has(type) ? (`crm.timeline.type.${type}` as MessageKey) : 'crm.timeline.type.activity';

export function Timeline(props: {
  items: TimelineItem[];
  next: string | null;
  t: Translate;
  locale: Locale;
}) {
  const { t } = props;
  return (
    <section aria-labelledby="timeline-title" className="flex flex-col gap-3">
      <h2 id="timeline-title" className="font-semibold">
        {t('crm.timeline.title')}
      </h2>
      {props.items.length === 0 ? (
        <p className="text-sm text-muted">{t('crm.timeline.none')}</p>
      ) : (
        <ol data-testid="timeline" className="flex flex-col gap-2 text-sm">
          {props.items.map((item) => (
            <li
              key={`${item.type}:${item.id}`}
              className="flex flex-wrap gap-3 border-b border-line pb-2"
            >
              <span className="font-medium">{t(typeKey(item.type))}</span>
              <bdi>{item.summary ?? ''}</bdi>
              <time dateTime={item.at} className="text-muted">
                {formatDate(new Date(item.at), { locale: props.locale, withTime: true })}
              </time>
            </li>
          ))}
        </ol>
      )}
      {props.next ? (
        <a href={props.next} className="text-sm text-brand-700 underline">
          {t('crm.timeline.more')}
        </a>
      ) : null}
    </section>
  );
}
