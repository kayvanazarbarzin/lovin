-- 0040 — Brand Core versions (ADR-008 §1, T-312). Every save is a new row; a second person
-- approves a draft, which makes it the brand's current core (the previous one is retired).
-- Rollback = a new version restoring an older approved one, approved by whoever restores it
-- (its content already passed a second person), so the four-eyes check skips restored rows.
CREATE TABLE cntn.brand_core_version (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  brand_id         uuid NOT NULL REFERENCES cntn.brand(id),
  number           integer NOT NULL CHECK (number > 0),
  sections         jsonb NOT NULL CHECK (jsonb_typeof(sections) = 'object'),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  restored_from    uuid REFERENCES cntn.brand_core_version(id),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  approved_by      uuid REFERENCES orgs.user_profile(id),
  approved_at      timestamptz,
  UNIQUE (brand_id, number),
  CHECK ((status = 'draft') = (approved_by IS NULL)),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK (restored_from IS NOT NULL OR approved_by IS DISTINCT FROM created_by)
);

-- At most one current (approved) core per brand.
CREATE UNIQUE INDEX brand_core_version_current
  ON cntn.brand_core_version (brand_id) WHERE status = 'approved';
