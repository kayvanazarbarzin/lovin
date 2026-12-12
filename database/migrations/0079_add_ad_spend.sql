-- 0079 — ad spend sources (T-505, MKT-008, ADR-008 §2 amendment): ad platform accounts, their ad
-- sets (each credited to one campaign and optionally one of its touchpoints) and one row of daily
-- spend, impressions and clicks per ad set and day. Every daily row carries its provenance
-- (`source`, the import it came from) and a data-quality label: `api` (pulled from the platform),
-- `import` (a platform export file), `manual` (typed in) or `estimated`. A newer figure for the
-- same ad set and day replaces the row (platforms revise recent days), so the row is not
-- append-only; every import and hand entry writes an audit row. `day` is the tenant-local day.
CREATE TABLE mktg.ad_account (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  platform         text NOT NULL
                   CHECK (platform IN ('yektanet', 'tapsell', 'google_ads', 'meta', 'other')),
  external_id      text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 100),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  currency         char(3) NOT NULL,
  -- The channel key the account's spend is reported under: leads count for it by their UTM source.
  utm_source       text NOT NULL CHECK (char_length(utm_source) BETWEEN 1 AND 100),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, platform, external_id)
);
CREATE INDEX ad_account_unit_idx ON mktg.ad_account (tenant_id, business_unit_id);

CREATE TABLE mktg.ad_set (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  -- The campaign's unit: the ad set is analysed and edited with its campaign.
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  ad_account_id    uuid NOT NULL REFERENCES mktg.ad_account(id),
  campaign_id      uuid NOT NULL REFERENCES mktg.campaign(id),
  touchpoint_id    uuid REFERENCES mktg.touchpoint(id),
  external_id      text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 100),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ad_account_id, external_id)
);
CREATE INDEX ad_set_campaign_idx ON mktg.ad_set (tenant_id, campaign_id);

CREATE TABLE mktg.ad_metric (
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  ad_set_id   uuid NOT NULL REFERENCES mktg.ad_set(id),
  day         date NOT NULL,
  spend       numeric(18, 2) NOT NULL CHECK (spend >= 0),
  impressions bigint NOT NULL CHECK (impressions >= 0),
  clicks      bigint NOT NULL CHECK (clicks >= 0),
  label       text NOT NULL CHECK (label IN ('api', 'import', 'manual', 'estimated')),
  source      text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 100),
  -- All rows written by one import share it; hand entries and API pulls have none.
  import_id   uuid,
  updated_by  uuid REFERENCES orgs.user_profile(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ad_set_id, day)
);
CREATE INDEX ad_metric_tenant_idx ON mktg.ad_metric (tenant_id, day);
