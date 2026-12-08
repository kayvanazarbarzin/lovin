-- 0047 — saved audience segments (PRD MKT-003, T-322) in `mktg`, owned by `modules/marketing`.
-- A segment belongs to a business unit (optional team, owner = creator); every rule change is a new
-- numbered version, and versions are never changed, so a broadcast or touchpoint that targets a
-- version keeps its rules. The rules (`definition`) are validated and compiled to parameterized
-- SQL by the API; the database only checks their shape.
CREATE TABLE mktg.segment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  team_id          uuid REFERENCES orgs.team(id),
  owner_id         uuid NOT NULL REFERENCES orgs.user_profile(id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  current_version  int NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX segment_unit_idx ON mktg.segment (tenant_id, business_unit_id);

CREATE TABLE mktg.segment_version (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  segment_id uuid NOT NULL REFERENCES mktg.segment(id),
  number     int NOT NULL CHECK (number >= 1),
  channel    text NOT NULL CHECK (channel IN ('email', 'bale', 'telegram', 'rubika')),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition -> 'rules') = 'array'),
  created_by uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (segment_id, number)
);
-- Versions are immutable for the application.
REVOKE UPDATE, DELETE ON mktg.segment_version FROM lavin_app;

ALTER TABLE mktg.touchpoint
  ADD CONSTRAINT touchpoint_segment_version_fk
  FOREIGN KEY (segment_version_id) REFERENCES mktg.segment_version(id);

-- A broadcast may target a segment version: its in-scope contacts are frozen into `contact_ids`
-- when the draft is created, so a segment audience may exceed the 1000 hand-picked contacts.
ALTER TABLE chnl.broadcast ADD COLUMN segment_version_id uuid REFERENCES mktg.segment_version(id);
ALTER TABLE chnl.broadcast DROP CONSTRAINT broadcast_contact_ids_check;
ALTER TABLE chnl.broadcast ADD CONSTRAINT broadcast_contact_ids_check
  CHECK (cardinality(contact_ids) BETWEEN 1 AND 10000);
