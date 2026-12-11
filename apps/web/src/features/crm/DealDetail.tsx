// Read-only parts of the deal page (T-541): the header and the fields, with the stage named from
// the pipeline version the deal pinned (the board keeps older stages) and links to the contact and
// account. The stage changes only on the board.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import type { Deal } from './deal-model.ts';

export interface LinkedRecord {
  href: string;
  name: string;
}

export interface DealContext {
  pipeline: string;
  stage: string;
  owner: string;
  contact: LinkedRecord | null;
  account: LinkedRecord | null;
}

export function DealHeader({ deal, t }: { deal: Deal; t: Translate }) {
  return (
    <header className="flex flex-col gap-1">
      <a
        href={`/crm/deals?pipeline=${deal.pipeline_key}`}
        className="text-sm text-brand-700 underline"
      >
        {t('crm.deals.back')}
      </a>
      <h1 className="text-xl font-semibold">
        <bdi>{deal.title ?? '—'}</bdi>
      </h1>
    </header>
  );
}

function Row(props: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted">{props.label}</dt>
      <dd>{props.children}</dd>
    </>
  );
}

function Linked({ record }: { record: LinkedRecord | null }) {
  if (!record) return <>—</>;
  return (
    <a href={record.href} className="text-brand-700 underline">
      <bdi>{record.name}</bdi>
    </a>
  );
}

export function DealFields(props: {
  deal: Deal;
  context: DealContext;
  t: Translate;
  locale: Locale;
}) {
  const { deal, context, t, locale } = props;
  return (
    <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      <Row label={t('crm.deal.pipeline')}>
        <bdi>{context.pipeline}</bdi>
      </Row>
      <Row label={t('crm.deal.stage')}>
        <bdi data-testid="deal-stage">{context.stage}</bdi>
      </Row>
      {deal.lost_reason ? (
        <Row label={t('crm.deal.lostReason')}>
          <bdi>{deal.lost_reason}</bdi>
        </Row>
      ) : null}
      <Row label={t('crm.deal.amount')}>
        {deal.amount === null ? '—' : formatNumber(deal.amount, locale)}
      </Row>
      <Row label={t('crm.deal.contact')}>
        <Linked record={context.contact} />
      </Row>
      <Row label={t('crm.field.account_id')}>
        <Linked record={context.account} />
      </Row>
      <Row label={t('crm.field.owner')}>
        <bdi>{context.owner}</bdi>
      </Row>
      <Row label={t('crm.field.created_at')}>
        {formatDate(new Date(deal.created_at), { locale })}
      </Row>
    </dl>
  );
}
