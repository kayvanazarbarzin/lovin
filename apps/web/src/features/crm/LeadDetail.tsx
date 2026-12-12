// Parts of the lead page (T-540): its fields, the score with the rules behind it, and the duplicate
// warning. Hidden or masked contact fields come from the API's field policy as they are.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi } from '@lavin/ui';
import { leadName, shownScore, type Lead } from './lead-model.ts';

export function LeadHeader({ lead, t }: { lead: Lead; t: Translate }) {
  return (
    <header className="flex flex-col gap-1">
      <a href="/crm/leads" className="text-sm text-brand-700 underline">
        {t('crm.leads.back')}
      </a>
      <h1 className="text-xl font-semibold">
        <bdi>{leadName(lead)}</bdi>
      </h1>
    </header>
  );
}

function Row(props: { label: string; children: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted">{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

interface FieldsProps {
  lead: Lead;
  owner: string;
  /** The lead's account when the caller may see it (T-538). */
  account: { value: string; label: string } | undefined;
  t: Translate;
  locale: Locale;
}

export function LeadFields(props: FieldsProps) {
  const { lead, t, account } = props;
  return (
    <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      <Row label={t('crm.field.full_name')}>
        <bdi>{lead.full_name ?? '—'}</bdi>
      </Row>
      <Row label={t('crm.field.company_name')}>
        <bdi>{lead.company_name ?? '—'}</bdi>
      </Row>
      <Row label={t('crm.field.phone')}>
        <Bidi dir="ltr">{lead.phone ?? '—'}</Bidi>
      </Row>
      <Row label={t('crm.field.email')}>
        <Bidi dir="ltr">{lead.email ?? '—'}</Bidi>
      </Row>
      <Row label={t('crm.field.status')}>{t(`crm.leadStatus.${lead.status}`)}</Row>
      <Row label={t('crm.field.source')}>{t(`crm.leadSource.${lead.source}`)}</Row>
      <Row label={t('crm.field.owner')}>
        <bdi>{props.owner}</bdi>
      </Row>
      <Row label={t('crm.field.account_id')}>
        {account ? (
          <a href={`/crm/accounts/${account.value}`} className="text-brand-700 underline">
            <bdi>{account.label}</bdi>
          </a>
        ) : (
          '—'
        )}
      </Row>
      <Row label={t('crm.field.created_at')}>
        {formatDate(new Date(lead.created_at), { locale: props.locale })}
      </Row>
    </dl>
  );
}

const signed = (points: number, locale: Locale) =>
  `${points > 0 ? '+' : ''}${formatNumber(points, locale)}`;

function Reasons({ lead, t, locale }: { lead: Lead; t: Translate; locale: Locale }) {
  if (lead.score_base === null || lead.score_base === undefined)
    return <p className="text-sm text-muted">{t('crm.lead.noRules')}</p>;
  return (
    <ul className="flex flex-col gap-1 text-sm">
      <li>
        {t('crm.lead.base')}: <bdi dir="ltr">{signed(lead.score_base, locale)}</bdi>
      </li>
      {(lead.score_reasons ?? []).map((reason) => (
        <li key={`${reason.field}:${reason.equals}`}>
          {t(`crm.field.${reason.field}`)}:{' '}
          {reason.field === 'status'
            ? t(`crm.leadStatus.${reason.equals as Lead['status']}`)
            : t(`crm.leadSource.${reason.equals as Lead['source']}`)}{' '}
          <bdi dir="ltr">{signed(reason.points, locale)}</bdi>
        </li>
      ))}
    </ul>
  );
}

export function ScorePanel({ lead, t, locale }: { lead: Lead; t: Translate; locale: Locale }) {
  return (
    <section aria-labelledby="score-title" className="flex max-w-xl flex-col gap-2">
      <h2 id="score-title" className="font-semibold">
        {t('crm.field.score')}
      </h2>
      <p className="text-lg">
        {t('crm.lead.currentScore', { score: formatNumber(shownScore(lead), locale) })}
      </p>
      {lead.score_override === null ? null : (
        <p className="text-sm text-muted">
          {t('crm.lead.overridden', {
            override: formatNumber(lead.score_override, locale),
            rules: formatNumber(lead.score, locale),
          })}
        </p>
      )}
      <h3 className="text-sm font-medium">{t('crm.lead.reasons')}</h3>
      <Reasons lead={lead} t={t} locale={locale} />
    </section>
  );
}

export interface Candidate {
  lead: Lead;
  confidence: number;
}

function CandidateItem(props: {
  candidate: Candidate;
  /** The lead on this page: merged into the candidate, which stays. */
  leadId: string;
  canMerge: boolean;
  t: Translate;
  locale: Locale;
}) {
  const { candidate, t } = props;
  return (
    <li className="flex flex-wrap items-center gap-3">
      <a href={`/crm/leads/${candidate.lead.id}`} className="text-brand-700 underline">
        <bdi>{leadName(candidate.lead)}</bdi>
      </a>
      <span>
        {t('crm.lead.duplicates.confidence', {
          percent: formatNumber(Math.round(candidate.confidence * 100), props.locale),
        })}
      </span>
      {props.canMerge ? (
        <a
          href={`/crm/leads/${candidate.lead.id}/merge?with=${props.leadId}`}
          className="text-brand-700 underline"
        >
          {t('crm.lead.duplicates.merge')}
        </a>
      ) : null}
    </li>
  );
}

export function DuplicateWarning(props: {
  lead: Lead;
  candidates: Candidate[];
  canMerge: boolean;
  t: Translate;
  locale: Locale;
}) {
  const { t } = props;
  if (props.candidates.length === 0) return null;
  return (
    <section
      aria-labelledby="duplicates-title"
      className="flex max-w-xl flex-col gap-2 rounded-control border border-brand-600 bg-subtle p-4"
    >
      <h2 id="duplicates-title" className="font-semibold">
        {t('crm.lead.duplicates.title')}
      </h2>
      <p className="text-sm">{t('crm.lead.duplicates.text')}</p>
      <ul className="flex flex-col gap-2 text-sm">
        {props.candidates.map((candidate) => (
          <CandidateItem
            key={candidate.lead.id}
            candidate={candidate}
            leadId={props.lead.id}
            canMerge={props.canMerge}
            t={t}
            locale={props.locale}
          />
        ))}
      </ul>
    </section>
  );
}
