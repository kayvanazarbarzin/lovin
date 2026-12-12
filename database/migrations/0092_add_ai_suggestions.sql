-- T-527 (AI-009): AI suggestions are drafts a person decides on. A campaign suggestion holds the
-- proposed steps (channel, day, segment version, copy) with the model's provenance until someone
-- who may edit the campaign accepts it (the steps become touchpoints and AI content drafts) or
-- rejects it (nothing else changes). A brand voice suggestion is an ordinary draft Brand Core
-- version marked with its provenance; approval stays the second person's (T-312).
CREATE TABLE mktg.campaign_suggestion (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  campaign_id      uuid NOT NULL REFERENCES mktg.campaign(id),
  brand_id         uuid NOT NULL REFERENCES cntn.brand(id),
  brief            text NOT NULL CHECK (char_length(brief) BETWEEN 1 AND 2000),
  steps            jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array'),
  ai               jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'accepted', 'rejected')),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid,
  decided_at       timestamptz,
  CHECK ((status = 'draft') = (decided_by IS NULL AND decided_at IS NULL))
);
CREATE INDEX campaign_suggestion_campaign_idx ON mktg.campaign_suggestion (campaign_id, created_at DESC);
REVOKE DELETE, TRUNCATE ON mktg.campaign_suggestion FROM lavin_app;
GRANT SELECT, INSERT, UPDATE ON mktg.campaign_suggestion TO lavin_app;

ALTER TABLE cntn.brand_core_version ADD COLUMN ai jsonb;
