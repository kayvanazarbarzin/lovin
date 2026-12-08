-- 0042 — asset library (ADR-008 §1/§4, PRD CNT-008, T-314): one row per asset in a business
-- unit, one immutable row per uploaded file. Bytes live in object storage (packages/files); a
-- version exists only when the upload passed the tenant file policy and, with antivirus on, a
-- clean scan. An asset whose licence expired may not enter new drafts or publications.
CREATE TABLE cntn.asset (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id   uuid NOT NULL REFERENCES orgs.business_unit(id),
  kind               text NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'font', 'file')),
  title              text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  owner_id           uuid NOT NULL REFERENCES orgs.user_profile(id),
  usage_rights       text NOT NULL DEFAULT '' CHECK (char_length(usage_rights) <= 2000),
  licence_expires_at timestamptz,
  tags               text[] NOT NULL DEFAULT '{}',
  current_version    int NOT NULL DEFAULT 1,
  version            bigint NOT NULL DEFAULT 1,
  deleted_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_unit_idx ON cntn.asset (tenant_id, business_unit_id) WHERE deleted_at IS NULL;
CREATE INDEX asset_tags_idx ON cntn.asset USING gin (tags);

CREATE TABLE cntn.asset_version (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  asset_id    uuid NOT NULL REFERENCES cntn.asset(id),
  number      int NOT NULL CHECK (number >= 1),
  object_key  text NOT NULL UNIQUE,
  file_name   text NOT NULL,
  file_type   text NOT NULL,
  media_type  text NOT NULL,
  size_bytes  bigint NOT NULL CHECK (size_bytes > 0),
  width       int CHECK (width > 0),
  height      int CHECK (height > 0),
  scan_status text NOT NULL CHECK (scan_status IN ('not_scanned', 'clean')),
  created_by  uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, number)
);
