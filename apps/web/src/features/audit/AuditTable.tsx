// The audit log's rows (T-612): time, person, action in words with its code, record, result and the
// recorded details. The person and the record narrow the list to themselves.
import { formatDate, type Locale, type MessageKey, type Translate } from '@lavin/i18n';
import { Bidi, DataTable } from '@lavin/ui';
import {
  actionWords,
  detailLines,
  pageHref,
  typeWords,
  type AuditEvent,
  type AuditFilters,
} from './audit-model.ts';

export interface AuditView {
  filters: AuditFilters;
  /** Names of the people on the page by their id. */
  names: Record<string, string>;
  t: Translate;
  locale: Locale;
}
const HEADINGS = [
  'audit.when',
  'audit.who',
  'audit.what',
  'audit.record',
  'audit.outcome',
  'audit.details',
] as const satisfies readonly MessageKey[];
const LINK = 'text-brand-700 underline';
const OUTCOME_TONE = {
  success: 'text-ink',
  denied: 'font-medium text-danger-600',
  error: 'font-medium text-danger-600',
} as const;

/** A code, an id or a username inside right-to-left text. */
const Code = ({ children }: { children: string }) => (
  <Bidi dir="ltr">
    <code className="text-xs break-all">{children}</code>
  </Bidi>
);

function Actor({ event, view }: { event: AuditEvent; view: AuditView }) {
  const { filters, names, t } = view;
  const name = names[event.actor_id];
  return (
    <>
      {event.actor_type === 'user' ? null : `${t(`audit.actor.${event.actor_type}`)} `}
      <a className={LINK} href={pageHref({ ...filters, actor: event.actor_id })}>
        {name ? <bdi>{name}</bdi> : <Code>{event.actor_id}</Code>}
      </a>
    </>
  );
}

function RecordCell({ event, view }: { event: AuditEvent; view: AuditView }) {
  const { filters, t } = view;
  return (
    <div className="flex flex-col">
      <span>{typeWords(event.entity_type, t)}</span>
      {event.entity_id ? (
        <a className={LINK} href={pageHref({ ...filters, record: event.entity_id })}>
          <Code>{event.entity_id}</Code>
        </a>
      ) : null}
    </div>
  );
}

function Details({ event, view }: { event: AuditEvent; view: AuditView }) {
  const { t } = view;
  const what = actionWords(event.action, t);
  return (
    <details>
      <summary className="cursor-pointer" aria-label={t('audit.details.of', { what })}>
        {t('audit.details')}
      </summary>
      <dl className="flex flex-col gap-1 pt-2">
        {detailLines(event.changes, t).map((line) => (
          <div key={line.name} className="flex flex-wrap gap-2">
            <dt className="text-muted">
              <Code>{line.name}</Code>
            </dt>
            <dd dir="auto" className="break-all">
              {line.value}
            </dd>
          </div>
        ))}
      </dl>
      <a className={LINK} href={pageHref({ request: event.correlation_id })}>
        {t('audit.sameRequest')}
      </a>
    </details>
  );
}

function Row({ event, view }: { event: AuditEvent; view: AuditView }) {
  const { t, locale } = view;
  const words = actionWords(event.action, t);
  return (
    <tr className="border-b border-line align-top">
      <td>
        <time dateTime={event.occurred_at}>
          {formatDate(new Date(event.occurred_at), { locale, withTime: true })}
        </time>
      </td>
      <td>
        <Actor event={event} view={view} />
      </td>
      <td>
        <div className="flex flex-col">
          {words === event.action ? null : <span>{words}</span>}
          <Code>{event.action}</Code>
        </div>
      </td>
      <td>
        <RecordCell event={event} view={view} />
      </td>
      <td className={OUTCOME_TONE[event.outcome]}>{t(`audit.outcome.${event.outcome}`)}</td>
      <td>
        <Details event={event} view={view} />
      </td>
    </tr>
  );
}

export function AuditTable({ events, view }: { events: AuditEvent[]; view: AuditView }) {
  const { t } = view;
  if (events.length === 0) return <p className="text-sm text-muted">{t('audit.none')}</p>;
  return (
    <DataTable>
      <caption className="sr-only">{t('audit.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          {HEADINGS.map((key) => (
            <th key={key} scope="col">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {events.map((event) => (
          <Row key={event.id} event={event} view={view} />
        ))}
      </tbody>
    </DataTable>
  );
}
