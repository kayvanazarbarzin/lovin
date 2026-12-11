// The quotes and contracts of a deal on its page (T-542): the latest version of each with its
// approval state, newest first, and a link to make one with a create grant.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { stateKey, type SalesDocument } from './document-model.ts';

export function StateText({ state, t }: { state: string; t: Translate }) {
  const key = stateKey(state);
  return <>{key ? t(key) : state}</>;
}

function DocumentRow(props: {
  dealId: string;
  document: SalesDocument;
  t: Translate;
  locale: Locale;
}) {
  const { document, t, locale } = props;
  return (
    <tr className="border-b border-line">
      <td className="p-2">
        <a
          href={`/crm/deals/${props.dealId}/documents/${document.id}`}
          className="text-brand-700 underline"
        >
          <bdi>{document.title}</bdi>
        </a>
      </td>
      <td className="p-2">{t(`sale.template.${document.template_key}`)}</td>
      <td className="p-2">{formatNumber(document.version, locale)}</td>
      <td className="p-2" data-testid="document-state">
        <StateText state={document.state} t={t} />
      </td>
      <td className="p-2">{formatDate(new Date(document.created_at), { locale })}</td>
    </tr>
  );
}

const HEADS = [
  'crm.field.title',
  'crm.document.template',
  'crm.document.version',
  'crm.document.stateTitle',
  'crm.field.created_at',
] as const;

function DocumentTable(props: {
  dealId: string;
  documents: SalesDocument[];
  t: Translate;
  locale: Locale;
}) {
  const { t } = props;
  if (props.documents.length === 0)
    return <p className="text-sm text-muted">{t('crm.documents.none')}</p>;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('crm.documents.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          {HEADS.map((key) => (
            <th key={key} className="p-2 text-start">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.documents.map((document) => (
          <DocumentRow key={document.id} {...props} document={document} />
        ))}
      </tbody>
    </table>
  );
}

/** Shown when the API lists the deal's documents (`null`: refused); "new" with a create grant. */
export function DealDocuments(props: {
  dealId: string;
  documents: SalesDocument[] | null;
  can: (permission: string) => boolean;
  t: Translate;
  locale: Locale;
}) {
  const { t, documents } = props;
  if (!documents) return null;
  const canCreate = props.can('crm.quote.create') || props.can('crm.contract.create');
  return (
    <section aria-labelledby="documents-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="documents-title" className="font-semibold">
          {t('crm.documents.title')}
        </h2>
        {canCreate ? (
          <a
            href={`/crm/deals/${props.dealId}/documents/new`}
            className="text-sm text-brand-700 underline"
          >
            {t('crm.documents.new')}
          </a>
        ) : null}
      </div>
      <DocumentTable dealId={props.dealId} documents={documents} t={t} locale={props.locale} />
    </section>
  );
}
