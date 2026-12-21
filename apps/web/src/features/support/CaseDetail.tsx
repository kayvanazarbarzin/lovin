// Parts of the case page (T-550): its header and fields — status, severity, source, assignee, SLA
// due (red once passed on an open case), consent and recording references, and the resolution of
// a closed case. Times are shown in the user's calendar, stored as UTC by the API. A caller who may
// hear call recordings gets the player instead of the recording's id (T-571). The case's contact
// links to the contact page when the caller may read it (T-588).
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi } from '@lavin/ui';
import type { ReactNode } from 'react';
import { RecordingPlayer } from '../cti/RecordingPlayer.tsx';
import { overdue, type Case } from './case-model.ts';

export function CaseHeader(props: { item: Case; t: Translate; locale: Locale }) {
  const { item, t } = props;
  return (
    <header className="flex flex-col gap-1">
      <a href="/support/cases" className="text-sm text-brand-700 underline">
        {t('support.case.back')}
      </a>
      <h1 className="text-xl font-semibold">
        {t('support.case.heading', { number: formatNumber(item.number, props.locale) })} —{' '}
        <bdi>{item.title}</bdi>
      </h1>
    </header>
  );
}

function Row(props: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted">{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

const reference = (id: string | null) => (id ? <Bidi dir="ltr">{id}</Bidi> : '—');

function SlaDue({ item, t, locale }: { item: Case; t: Translate; locale: Locale }) {
  if (!item.sla_due_at) return <>{t('support.case.slaNone')}</>;
  const when = formatDate(new Date(item.sla_due_at), { locale, withTime: true });
  if (!overdue(item)) return <>{when}</>;
  return (
    <span className="font-semibold text-danger-600">{t('support.case.slaPassed', { when })}</span>
  );
}

/** What the caller may do with call recordings (cti.recording.view / .download). */
export interface RecordingAccess {
  play: boolean;
  download: boolean;
}

/** The case's contact, when it has one the caller may read. */
export type CaseContact = { id: string; name: string } | null;

function ContactLink({ contact }: { contact: CaseContact }) {
  if (!contact) return <>—</>;
  return (
    <a href={`/crm/contacts/${contact.id}`} className="text-brand-700 underline">
      <bdi>{contact.name}</bdi>
    </a>
  );
}

function Recording({ id, access }: { id: string | null; access: RecordingAccess }) {
  if (!id || !access.play) return reference(id);
  return <RecordingPlayer id={id} canDownload={access.download} />;
}

export function CaseFields(props: {
  item: Case;
  assignee: string;
  recording: RecordingAccess;
  contact: CaseContact;
  t: Translate;
  locale: Locale;
}) {
  const { item, t, locale } = props;
  const date = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  return (
    <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      <Row label={t('support.case.status')}>{t(`support.case.status.${item.status}`)}</Row>
      <Row label={t('support.case.severity')}>
        {item.severity ? t(`support.case.severity.${item.severity}`) : '—'}
      </Row>
      <Row label={t('support.case.source')}>{t(`support.case.source.${item.source}`)}</Row>
      <Row label={t('support.case.contact')}>
        <ContactLink contact={props.contact} />
      </Row>
      <Row label={t('support.case.assignee')}>{props.assignee}</Row>
      <Row label={t('support.case.slaDue')}>
        <SlaDue item={item} t={t} locale={locale} />
      </Row>
      <Row label={t('support.case.created')}>{date(item.created_at)}</Row>
      <Row label={t('support.case.consent')}>{reference(item.consent_id)}</Row>
      <Row label={t('support.case.recording')}>
        <Recording id={item.recording_id} access={props.recording} />
      </Row>
      {item.closed_at ? <Row label={t('support.case.closed')}>{date(item.closed_at)}</Row> : null}
      {item.resolution ? (
        <Row label={t('support.case.resolution')}>
          <bdi className="whitespace-pre-wrap">{item.resolution}</bdi>
        </Row>
      ) : null}
    </dl>
  );
}
