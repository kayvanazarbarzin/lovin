-- 0082 — A/B experiments (T-510, MKT-009, ADR-008 §2 amendment 3). An experiment tests the text of
-- a touchpoint (metric: clicks on the touchpoint's short links) or the headline / call to action of
-- a lead form and its landing page (metric: submissions). Each visitor or contact is assigned a
-- variant by hashing its id with the experiment id; the exposure row keeps only that hash, never
-- the id. The stopping rule (fixed sample per arm, then a two-proportion z-test; or the maximum
-- duration with no winner) writes `result` once, and a stopped experiment never changes again.
CREATE TABLE mktg.experiment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  -- The campaign's scope columns: the experiment is seen and edited with its campaign.
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  campaign_id      uuid NOT NULL REFERENCES mktg.campaign(id),
  touchpoint_id    uuid REFERENCES mktg.touchpoint(id),
  lead_form_id     uuid REFERENCES mktg.lead_form(id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  target           text NOT NULL CHECK (target IN ('touchpoint_text', 'landing_headline', 'form_cta')),
  metric           text NOT NULL CHECK (metric IN ('click', 'submission')),
  min_sample       int NOT NULL CHECK (min_sample BETWEEN 10 AND 1000000),
  max_days         int NOT NULL CHECK (max_days BETWEEN 1 AND 180),
  significance     numeric(3, 2) NOT NULL CHECK (significance IN (0.01, 0.05, 0.10)),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'running', 'stopped')),
  started_at       timestamptz,
  stopped_at       timestamptz,
  stop_reason      text CHECK (stop_reason IN ('sample_reached', 'max_duration', 'manual')),
  result           jsonb,
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          bigint NOT NULL DEFAULT 1,
  CHECK ((target = 'touchpoint_text') = (touchpoint_id IS NOT NULL)),
  CHECK ((target = 'touchpoint_text') = (lead_form_id IS NULL)),
  CHECK ((target = 'touchpoint_text') = (metric = 'click')),
  CHECK ((status = 'draft') = (started_at IS NULL)),
  CHECK ((status = 'stopped') = (stopped_at IS NOT NULL AND stop_reason IS NOT NULL
                                 AND result IS NOT NULL))
);
CREATE INDEX experiment_campaign_idx ON mktg.experiment (campaign_id, created_at);
-- One running experiment per touchpoint and per lead form.
CREATE UNIQUE INDEX experiment_running_touchpoint ON mktg.experiment (touchpoint_id)
  WHERE status = 'running';
CREATE UNIQUE INDEX experiment_running_form ON mktg.experiment (lead_form_id)
  WHERE status = 'running';

CREATE TABLE mktg.experiment_variant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  experiment_id uuid NOT NULL REFERENCES mktg.experiment(id),
  key           text NOT NULL CHECK (key ~ '^[a-d]$'),
  text          text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000),
  weight        int NOT NULL CHECK (weight BETWEEN 1 AND 99),
  is_baseline   boolean NOT NULL DEFAULT false,
  UNIQUE (experiment_id, key)
);
CREATE UNIQUE INDEX experiment_variant_baseline ON mktg.experiment_variant (experiment_id)
  WHERE is_baseline;

CREATE TABLE mktg.experiment_exposure (
  experiment_id uuid NOT NULL REFERENCES mktg.experiment(id),
  -- sha256 of the experiment id and the visitor or contact id (hex).
  subject_hash  text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  variant_id    uuid NOT NULL REFERENCES mktg.experiment_variant(id),
  exposed_at    timestamptz NOT NULL DEFAULT now(),
  converted_at  timestamptz,
  PRIMARY KEY (experiment_id, subject_hash)
);
CREATE INDEX experiment_exposure_variant_idx ON mktg.experiment_exposure (experiment_id, variant_id);
-- Variants and exposures are written by the app; a variant is never edited.
REVOKE UPDATE, DELETE ON mktg.experiment_variant FROM lavin_app;
REVOKE DELETE ON mktg.experiment_exposure FROM lavin_app;
