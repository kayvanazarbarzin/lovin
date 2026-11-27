-- 0006 — `sale`: read projection of Corteza CRM records (ADR-006, owner approval 2026-11-27).
-- Written only by the crm-adapter projector in apps/worker; Corteza stays the system of record.
CREATE SCHEMA sale;

CREATE TABLE sale.crm_record (
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  entity        text NOT NULL CHECK (entity IN ('lead','account','contact','deal')),
  record_id     text NOT NULL,                    -- Corteza record id (uint64 as text)
  revision      integer NOT NULL,
  team_id       uuid,
  owner_user_id uuid,
  fields        jsonb NOT NULL,
  changed_at    timestamptz NOT NULL,
  deleted       boolean NOT NULL DEFAULT false,   -- Corteza soft delete; rows are never removed
  projected_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, entity, record_id)
);
CREATE INDEX crm_record_team ON sale.crm_record (tenant_id, entity, team_id) WHERE NOT deleted;

CREATE TABLE sale.crm_cursor (
  tenant_id uuid NOT NULL REFERENCES orgs.tenant(id),
  name      text NOT NULL,                        -- entity name
  cursor    timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, name)
);

GRANT USAGE ON SCHEMA sale TO lavin_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sale TO lavin_app;
ALTER DEFAULT PRIVILEGES FOR ROLE lavin_migrator IN SCHEMA sale
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lavin_app;
