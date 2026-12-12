// SEO audit runs (T-512, behind `feature.marketing.seo`): the tenant's public pages — active lead
// forms of campaigns that still run, around the approved version of their landing draft (drafts
// and closed or paused pages are never audited) — are audited together (duplicate titles, links
// between pages) and their rows replaced in one transaction. Public base = the tenant's
// `ops.public_base_url`, else the installation's web address. Runs on demand and on every change
// that can alter a page (review of a landing version, lead form, campaign): `seoAuditConsumer`.
import type { Access } from '@lavin/authz';
import type { EventHandler, Queryable } from '@lavin/events';
import { activeValues, isFeatureEnabled, PUBLIC_BASE_URL_KEY } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { approvedLandingContent } from '../content/index.ts';
import { campaignScope } from './campaigns.ts';
import { auditPages, type AuditPage, type Finding } from './seo-audit.ts';
import { pageFacts } from './seo-page.ts';

export const SEO_FEATURE = 'feature.marketing.seo' as const;

interface PublicPageRow {
  id: string;
  code: string;
  title: string;
  landing_draft_id: string | null;
  updated_at: Date;
}

/** The tenant's public base URL (no trailing slash). */
export async function pageBase(db: Queryable, tenantId: string, webUrl: string) {
  const values = await activeValues(db, tenantId, 'prod', [PUBLIC_BASE_URL_KEY]);
  const value = values.get(PUBLIC_BASE_URL_KEY)?.value;
  const base = typeof value === 'string' && /^https?:\/\//u.test(value) ? value : webUrl;
  return base.replace(/\/+$/u, '');
}

async function publicPages(db: Queryable, tenantId: string) {
  const { rows } = await db.query<PublicPageRow>(
    `SELECT f.id, f.code, f.title, f.landing_draft_id, f.updated_at
       FROM mktg.lead_form f JOIN mktg.campaign c ON c.id = f.campaign_id
      WHERE f.tenant_id = $1 AND f.status = 'active'
        AND c.status NOT IN ('paused', 'completed', 'cancelled')
      ORDER BY f.created_at, f.id`,
    [tenantId],
  );
  return rows;
}

export interface ContentPage extends AuditPage {
  /** Last change of the page: the form's or its landing's approval, whichever is later. */
  lastmod: Date;
}

/** Every public page of the tenant with what it renders and its content blocks. */
export async function contentPages(db: Queryable, tenantId: string, base: string) {
  const pages: ContentPage[] = [];
  for (const row of await publicPages(db, tenantId)) {
    const draftId = row.landing_draft_id;
    const landing = draftId ? await approvedLandingContent(db, { tenantId, draftId }) : null;
    const facts = pageFacts({ code: row.code, formTitle: row.title, landing, base });
    const approved = landing?.approved_at.getTime() ?? 0;
    const lastmod = new Date(Math.max(row.updated_at.getTime(), approved));
    pages.push({ id: row.id, code: row.code, facts, blocks: landing?.blocks ?? [], lastmod });
  }
  return pages;
}

async function auditInput(db: Queryable, tenantId: string, base: string) {
  const pages = await contentPages(db, tenantId, base);
  const { rows } = await db.query<{ code: string }>(
    'SELECT code FROM mktg.short_link WHERE tenant_id = $1',
    [tenantId],
  );
  return { pages, shortLinks: new Set(rows.map((row) => row.code)) };
}

/** Audits every public page of the tenant and replaces its rows (inside the caller's transaction). */
export async function auditTenant(tx: ClientBase, input: { tenantId: string; webUrl: string }) {
  const base = await pageBase(tx, input.tenantId, input.webUrl);
  const { pages, shortLinks } = await auditInput(tx, input.tenantId, base);
  const findings = auditPages(pages, { base, shortLinks });
  await tx.query('DELETE FROM mktg.seo_audit WHERE tenant_id = $1', [input.tenantId]);
  for (const page of pages)
    await tx.query(
      `INSERT INTO mktg.seo_audit (tenant_id, lead_form_id, url, title, findings)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        input.tenantId,
        page.id,
        page.facts.canonical,
        page.facts.title,
        JSON.stringify(findings.get(page.id) ?? []),
      ],
    );
  return pages.length;
}

export interface AuditRow {
  lead_form_id: string;
  campaign_id: string;
  campaign_name: string;
  form_title: string;
  url: string;
  title: string;
  findings: Finding[];
  audited_at: Date;
}

/** The last audit of the public pages whose campaign the caller may view. */
export async function auditReport(db: Queryable, access: Access) {
  const scope = campaignScope(access, 'marketing.campaign.view', 2);
  const { rows } = await db.query<AuditRow>(
    `SELECT a.lead_form_id, c.id AS campaign_id, c.name AS campaign_name, f.title AS form_title,
            a.url, a.title, a.findings, a.audited_at
       FROM mktg.seo_audit a
       JOIN mktg.lead_form f ON f.id = a.lead_form_id
       JOIN mktg.campaign c ON c.id = f.campaign_id
      WHERE a.tenant_id = $1 AND ${scope.text}
      ORDER BY jsonb_array_length(a.findings) DESC, a.url`,
    [access.tenantId, ...scope.values],
  );
  return rows;
}

export const SEO_EVENTS = [
  'content.review.changed.v1',
  'marketing.lead_form.created.v1',
  'marketing.lead_form.updated.v1',
  'marketing.campaign.updated.v1',
];

/** Worker consumer: re-audits the tenant of a change while its SEO flag is on. */
export function seoAuditConsumer(webUrl: string): EventHandler {
  return async (event, tx) => {
    if (!(await isFeatureEnabled(tx, event.tenant_id, SEO_FEATURE))) return;
    await auditTenant(tx, { tenantId: event.tenant_id, webUrl });
  };
}
