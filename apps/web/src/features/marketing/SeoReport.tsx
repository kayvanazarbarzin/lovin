// The SEO report (T-512): per public page its address, campaign, rendered title and findings, each
// with its severity and what to do about it. Errors come first; a page without findings says so.
import type { MessageKey, Translate } from '@lavin/i18n';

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

function PageItem({ page, t }: { page: SeoPage; t: Translate }) {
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
    </li>
  );
}

export function SeoReport({ pages, t }: { pages: SeoPage[]; t: Translate }) {
  if (!pages.length) return <p className="text-sm">{t('seo.empty')}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {pages.map((page) => (
        <PageItem key={page.lead_form_id} page={page} t={t} />
      ))}
    </ul>
  );
}
