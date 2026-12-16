-- 0108 — ERP connector (T-509, SALE-011; owner 2026-12-16: Rahkaran, set up by the system admin as
-- a generic HTTP/SOAP template, read-only). One row per tenant once a connector is defined: the
-- definition and its secrets live in `conf.secret_ref` named `sale.erp_connector` (never returned);
-- this row holds the switch, the interval and the sync state. While `enabled` and the tenant's flag
-- `feature.sales.erp` is on, the worker reads customers, products with prices and invoice status
-- every `interval_minutes` (owner: 15 by default, admin-changeable) into `sale.erp_record`; a failed
-- sync changes no record, counts in `failures` and waits until `retry_at`.
CREATE TABLE sale.erp_connector (
  tenant_id        uuid PRIMARY KEY REFERENCES orgs.tenant(id),
  enabled          boolean NOT NULL DEFAULT false,
  interval_minutes integer NOT NULL DEFAULT 15 CHECK (interval_minutes BETWEEN 5 AND 1440),
  health           text NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown', 'up', 'down')),
  -- A short code (`unreachable`, `customer failed: 401`, …), never a secret, URL or record.
  health_detail    text CHECK (char_length(health_detail) <= 200),
  checked_at       timestamptz,
  synced_at        timestamptz,
  failures         integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  retry_at         timestamptz,
  updated_by       uuid REFERENCES orgs.user_profile(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- The ERP's records as last read (read projection, ADR-006 amendment T-509): `fields` holds the
-- admin-mapped values as text. A record a later full read no longer returns is marked `deleted`.
CREATE TABLE sale.erp_record (
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  entity      text NOT NULL CHECK (entity IN ('customer', 'product', 'invoice')),
  external_id text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 500),
  fields      jsonb NOT NULL,
  synced_at   timestamptz NOT NULL,
  deleted     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, entity, external_id)
);
