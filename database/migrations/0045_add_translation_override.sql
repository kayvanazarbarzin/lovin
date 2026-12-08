-- 0045 — tenant overrides of UI text (T-344, NFR-003). The bundles in packages/i18n stay the
-- defaults; a system admin replaces one key's text for the whole tenant (no per-user overrides).
-- "Back to default" keeps the row with text NULL and a higher version, so an editor holding an
-- older version still gets a conflict.
CREATE TABLE conf.translation_override (
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  locale     text NOT NULL CHECK (locale IN ('fa', 'en')),
  key        text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 200),
  text       text CHECK (char_length(text) BETWEEN 1 AND 1000),
  version    bigint NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL REFERENCES orgs.user_profile(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, locale, key)
);
