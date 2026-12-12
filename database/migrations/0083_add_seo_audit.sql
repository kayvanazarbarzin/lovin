-- 0083 — SEO audit of public pages (T-512, MKT-010, ADR-008 §2 amendment 4). A public page is an
-- active lead form of a campaign that still runs, served at `<base>/f/<code>` around the approved
-- version of its landing draft. One row per page holds its last audit: the canonical URL, the
-- title it renders and the findings (code, severity, numbers). A re-run replaces the tenant's rows
-- and removes pages that are no longer public; drafts and private pages never get a row.
CREATE TABLE mktg.seo_audit (
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  lead_form_id uuid NOT NULL REFERENCES mktg.lead_form(id),
  url          text NOT NULL CHECK (char_length(url) BETWEEN 1 AND 2000),
  title        text NOT NULL,
  findings     jsonb NOT NULL CHECK (jsonb_typeof(findings) = 'array'),
  audited_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, lead_form_id)
);
