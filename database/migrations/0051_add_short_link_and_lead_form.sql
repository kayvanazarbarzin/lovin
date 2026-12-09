-- 0051 — short links, their clicks and lead capture forms (ADR-008 §2, PRD MKT-002, T-321) in
-- `mktg`, owned by `modules/marketing`.
-- A short link belongs to one touchpoint; `target_url` is the final address with the touchpoint's
-- UTM parameters already applied, so the public redirect only looks the code up. Codes are unique
-- across the installation: the redirect resolves a code whatever host the link was printed with
-- (the base URL is a tenant setting and may change). Links are never edited.
-- A click keeps only its time and a bot flag: no IP address, no user agent (no PII).
-- A lead form belongs to a campaign: which contact fields it asks for, the consent text the person
-- agrees to, and optionally a `landing` content draft whose approved version is the page around it.
CREATE TABLE mktg.short_link (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  campaign_id      uuid NOT NULL REFERENCES mktg.campaign(id),
  touchpoint_id    uuid NOT NULL REFERENCES mktg.touchpoint(id),
  code             text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-Za-z]{8}$'),
  target_url       text NOT NULL CHECK (target_url ~ '^https?://' AND char_length(target_url) <= 4000),
  utm              jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(utm) = 'object'),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX short_link_touchpoint_idx ON mktg.short_link (touchpoint_id, created_at);

CREATE TABLE mktg.link_click (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  short_link_id uuid NOT NULL REFERENCES mktg.short_link(id),
  clicked_at    timestamptz NOT NULL DEFAULT now(),
  is_bot        boolean NOT NULL
);
CREATE INDEX link_click_link_idx ON mktg.link_click (short_link_id, clicked_at);

CREATE TABLE mktg.lead_form (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  campaign_id      uuid NOT NULL REFERENCES mktg.campaign(id),
  code             text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-Za-z]{10}$'),
  title            text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  fields           jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'array'),
  consent_text     text NOT NULL CHECK (char_length(consent_text) BETWEEN 1 AND 2000),
  landing_draft_id uuid REFERENCES cntn.draft(id),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_form_campaign_idx ON mktg.lead_form (campaign_id, created_at);

-- Links and clicks are written once (0041's default privileges grant the rest).
REVOKE UPDATE, DELETE ON mktg.short_link, mktg.link_click FROM lavin_app;
