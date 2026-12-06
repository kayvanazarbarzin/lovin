-- 0039 — schema `cntn` (ADR-008 §1, T-311): the content studio, owned and written only by
-- `modules/content`. A brand is the business unit's voice: exactly one per business unit.
-- pg_trgm (PostgreSQL contrib, trusted extension) serves near-duplicate idea search in T-313.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA cntn;

CREATE TABLE cntn.brand (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  created_by       uuid REFERENCES orgs.user_profile(id),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, business_unit_id)
);

GRANT USAGE ON SCHEMA cntn TO lavin_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA cntn TO lavin_app;
ALTER DEFAULT PRIVILEGES FOR ROLE lavin_migrator IN SCHEMA cntn
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lavin_app;
