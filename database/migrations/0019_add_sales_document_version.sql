-- Immutable issue content and operational delivery state. CRM metadata lives in Corteza.
CREATE TABLE sale.document_version (
  tenant_id uuid NOT NULL REFERENCES orgs.tenant(id),
  document_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  kind text NOT NULL CHECK (kind IN ('quote','contract')),
  template_key text NOT NULL CHECK (template_key IN ('quote','proposal','contract')),
  title text NOT NULL,
  paragraphs text[] NOT NULL,
  discount_percent numeric NOT NULL CHECK (discount_percent BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN
    ('draft','unconfigured','review','approving','rejecting','rejected','ready','sent','viewed','accepted','superseded')),
  process_id text,
  pdf bytea,
  grant_id uuid UNIQUE,
  expires_at timestamptz,
  accepted_at timestamptz,
  PRIMARY KEY (tenant_id, document_id, version),
  CHECK ((grant_id IS NULL) = (expires_at IS NULL)),
  CHECK ((state = 'accepted') = (accepted_at IS NOT NULL))
);

REVOKE UPDATE, DELETE, TRUNCATE ON sale.document_version FROM lavin_app;
GRANT UPDATE (state, process_id, pdf, grant_id, expires_at, accepted_at)
  ON sale.document_version TO lavin_app;
