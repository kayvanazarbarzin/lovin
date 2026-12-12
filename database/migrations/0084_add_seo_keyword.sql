-- 0084 — keyword → page mapping (T-513, MKT-010): the search keywords a public landing page is
-- meant to rank for. A keyword on two pages is a cannibalisation warning; a page whose text names
-- another page's keyword without linking to it gets an internal-link suggestion. Keywords are
-- stored Persian-normalized and lower-case; a page's set is replaced as a whole.
CREATE TABLE mktg.seo_keyword (
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  lead_form_id uuid NOT NULL REFERENCES mktg.lead_form(id),
  keyword      text NOT NULL CHECK (char_length(keyword) BETWEEN 1 AND 100),
  created_by   uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, lead_form_id, keyword)
);
CREATE INDEX seo_keyword_keyword_idx ON mktg.seo_keyword (tenant_id, keyword);
