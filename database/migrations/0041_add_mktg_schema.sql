-- 0041 — schema `mktg` (ADR-008 §2, T-320): marketing workspaces, campaigns and touchpoints,
-- owned and written only by `modules/marketing`. Scope columns: business unit on every row, team
-- and owner on campaigns (workspaces have no team; touchpoints follow their campaign).
-- Touchpoint draft/segment references get their foreign keys when cntn drafts (T-315) and
-- segment versions (T-322) exist.
CREATE SCHEMA mktg;

CREATE TABLE mktg.workspace (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  goal             text NOT NULL DEFAULT '' CHECK (char_length(goal) <= 2000),
  market           text NOT NULL DEFAULT '' CHECK (char_length(market) <= 2000),
  personas         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(personas) = 'array'),
  budget_amount    numeric(18, 2) CHECK (budget_amount >= 0),
  currency         char(3) NOT NULL DEFAULT 'IRR',
  kpis             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(kpis) = 'array'),
  owner_id         uuid NOT NULL REFERENCES orgs.user_profile(id),
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL,
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX workspace_unit_idx ON mktg.workspace (tenant_id, business_unit_id);

CREATE TABLE mktg.campaign (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id    uuid NOT NULL REFERENCES orgs.business_unit(id),
  workspace_id        uuid NOT NULL REFERENCES mktg.workspace(id),
  team_id             uuid REFERENCES orgs.team(id),
  owner_id            uuid NOT NULL REFERENCES orgs.user_profile(id),
  name                text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  objective           text NOT NULL DEFAULT '' CHECK (char_length(objective) <= 2000),
  status              text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'approved', 'running', 'paused', 'completed',
                                        'cancelled')),
  budget_amount       numeric(18, 2) CHECK (budget_amount >= 0),
  currency            char(3) NOT NULL DEFAULT 'IRR',
  kpis                jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(kpis) = 'array'),
  starts_at           timestamptz NOT NULL,
  ends_at             timestamptz NOT NULL,
  process_instance_id text,
  version             bigint NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX campaign_workspace_idx ON mktg.campaign (workspace_id);
CREATE INDEX campaign_unit_idx ON mktg.campaign (tenant_id, business_unit_id);

CREATE TABLE mktg.touchpoint (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id   uuid NOT NULL REFERENCES orgs.business_unit(id),
  campaign_id        uuid NOT NULL REFERENCES mktg.campaign(id),
  channel            text NOT NULL
                     CHECK (channel IN ('bale', 'rubika', 'telegram', 'email', 'sms', 'instagram',
                                        'website', 'manual')),
  channel_account_id uuid REFERENCES chnl.account(id),
  content_draft_id   uuid,
  segment_version_id uuid,
  scheduled_at       timestamptz,
  status             text NOT NULL DEFAULT 'planned'
                     CHECK (status IN ('planned', 'scheduled', 'running', 'done', 'cancelled')),
  utm                jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(utm) = 'object'),
  version            bigint NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX touchpoint_campaign_idx ON mktg.touchpoint (campaign_id);

GRANT USAGE ON SCHEMA mktg TO lavin_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA mktg TO lavin_app;
ALTER DEFAULT PRIVILEGES FOR ROLE lavin_migrator IN SCHEMA mktg
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lavin_app;
