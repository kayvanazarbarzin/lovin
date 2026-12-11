// Read-only parts of a quote or contract page (T-542): the header, the approval state of the
// latest version, its text, and every version with its state and PDF (once rendered).
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { StateText } from './DealDocuments.tsx';
import type { DocumentVersion, SalesDocument } from './document-model.ts';

interface View {
  dealId: string;
  t: Translate;
  locale: Locale;
}

export const pdfHref = (dealId: string, document: { id: string; version: number }) =>
  `/crm/deals/${dealId}/documents/${document.id}/pdf/${document.version}`;

export function DocumentHeader({ document, dealId, t }: View & { document: SalesDocument }) {
  return (
    <header className="flex flex-col gap-1">
      <a href={`/crm/deals/${dealId}`} className="text-sm text-brand-700 underline">
        {t('crm.documents.back')}
      </a>
      <h1 className="text-xl font-semibold">
        <bdi>{document.title}</bdi>
      </h1>
      <p className="text-sm text-muted">{t(`sale.template.${document.template_key}`)}</p>
    </header>
  );
}

export function DocumentStatus({ document, t, locale }: View & { document: SalesDocument }) {
  return (
    <section aria-labelledby="status-title" className="flex flex-col gap-2">
      <h2 id="status-title" className="font-semibold">
        {t('crm.document.stateTitle')}
      </h2>
      <p>
        {t('crm.document.currentVersion', { version: formatNumber(document.version, locale) })}
        {' — '}
        <strong data-testid="document-state">
          <StateText state={document.state} t={t} />
        </strong>
      </p>
      <p className="text-sm text-muted">
        {t('crm.document.discountShown', {
          percent: formatNumber(document.discount_percent, locale),
        })}
      </p>
      <div className="flex flex-col gap-2 rounded-control border border-line p-3 text-sm">
        {document.paragraphs.map((paragraph, index) => (
          <p key={index} dir="auto" className="whitespace-pre-line">
            {paragraph}
          </p>
        ))}
      </div>
    </section>
  );
}

function VersionRow({ version, dealId, t, locale }: View & { version: DocumentVersion }) {
  return (
    <tr className="border-b border-line">
      <td className="p-2">{formatNumber(version.version, locale)}</td>
      <td className="p-2">
        <StateText state={version.state} t={t} />
      </td>
      <td className="p-2">{formatNumber(version.discount_percent, locale)}</td>
      <td className="p-2">
        {formatDate(new Date(version.created_at), { locale, withTime: true })}
      </td>
      <td className="p-2">
        {version.pdf_ready ? (
          <a
            href={pdfHref(dealId, version)}
            target="_blank"
            rel="noopener"
            className="text-brand-700 underline"
          >
            {t('crm.document.pdf', { version: formatNumber(version.version, locale) })}
          </a>
        ) : (
          '—'
        )}
      </td>
    </tr>
  );
}

const HEADS = [
  'crm.document.version',
  'crm.document.stateTitle',
  'crm.document.discount',
  'crm.field.created_at',
  'crm.document.file',
] as const;

export function VersionHistory(props: View & { versions: DocumentVersion[] }) {
  const { t } = props;
  return (
    <section aria-labelledby="history-title" className="flex flex-col gap-2">
      <h2 id="history-title" className="font-semibold">
        {t('crm.document.history')}
      </h2>
      <table className="w-full text-sm">
        <caption className="sr-only">{t('crm.document.history')}</caption>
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
          {props.versions.map((version) => (
            <VersionRow key={version.version} {...props} version={version} />
          ))}
        </tbody>
      </table>
    </section>
  );
}
