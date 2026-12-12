// The SEO report (T-512): per public page its address, campaign, rendered title and findings, each
// with its severity and what to do about it. Errors come first; a page without findings says so.
// Each page also shows its keywords (T-513): editors set them; overlaps and link ideas are listed.
import type { MessageKey, Translate } from '@lavin/i18n';
import { SeoKeywordForm, SeoKeywordNotes, type KeywordMapping } from './SeoKeywords.tsx';

export interface SeoFinding {
  code: string;
  severity: 'error' | 'warning' | 'notice';
  value?: number;
}

export interface SeoPage {
  lead_form_id: string;
  campaign_name: string;
  url: string;
  title: string;
  findings: SeoFinding[];
}

const TONE = { error: 'font-semibold', warning: '', notice: 'text-muted' } as const;

function Finding({ finding, t }: { finding: SeoFinding; t: Translate }) {
  const key = `seo.finding.${finding.code}` as MessageKey;
  return (
    <li className={TONE[finding.severity]}>
      {t(`seo.severity.${finding.severity}`)}: {t(key, { value: finding.value ?? 0 })}
    </li>
  );
}

interface PageProps {
  page: SeoPage;
  mapping: KeywordMapping | undefined;
  canEdit: boolean;
  t: Translate;
}

function Keywords({ page, mapping, canEdit, t }: PageProps) {
  if (!mapping) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>
        {t('seo.keyword.list')}:{' '}
        {mapping.keywords.length ? mapping.keywords.join('، ') : t('seo.keyword.none')}
      </p>
      <SeoKeywordNotes mapping={mapping} />
      {canEdit ? <SeoKeywordForm mapping={mapping} title={page.title} /> : null}
    </div>
  );
}

function PageItem({ page, mapping, canEdit, t }: PageProps) {
  const id = `seo-${page.lead_form_id}`;
  return (
    <li className="flex flex-col gap-2 rounded-control border border-line p-3">
      <h3 id={id} className="font-semibold" dir="auto">
        {page.title}
      </h3>
      <p className="text-sm">
        <a className="underline" href={page.url} dir="ltr">
          {page.url}
        </a>{' '}
        — {page.campaign_name}
      </p>
      {page.findings.length ? (
        <ul aria-labelledby={id} className="ms-5 list-disc text-sm">
          {page.findings.map((finding) => (
            <Finding key={finding.code} finding={finding} t={t} />
          ))}
        </ul>
      ) : (
        <p className="text-sm">{t('seo.none')}</p>
      )}
      <Keywords page={page} mapping={mapping} canEdit={canEdit} t={t} />
    </li>
  );
}

export function SeoReport(props: {
  pages: SeoPage[];
  keywords: KeywordMapping[];
  canEdit: boolean;
  t: Translate;
}) {
  const { pages, t } = props;
  if (!pages.length) return <p className="text-sm">{t('seo.empty')}</p>;
  const mappings = new Map(props.keywords.map((item) => [item.lead_form_id, item]));
  return (
    <ul className="flex flex-col gap-3">
      {pages.map((page) => (
        <PageItem
          key={page.lead_form_id}
          page={page}
          mapping={mappings.get(page.lead_form_id)}
          canEdit={props.canEdit}
          t={t}
        />
      ))}
    </ul>
  );
}
