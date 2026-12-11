-- 0075 — Customer groups (T-537, ADR-006 §8, owner 2026-12-11). A group is manual (members picked
-- by hand), rule (members are the projected accounts its condition sets match) or mixed (both).
-- `rule` holds condition sets on account attributes: AND inside a set, OR between sets. Every
-- save is a new `version`; the worker recomputes the rule members of that version and records it
-- in `computed_version`, and recomputes one account when its projection changes.
CREATE TABLE sale.customer_group (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  key              text NOT NULL CHECK (key ~ '^[a-z0-9_]{1,40}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind             text NOT NULL CHECK (kind IN ('manual', 'rule', 'mixed')),
  rule             jsonb NOT NULL DEFAULT '{"any": []}',
  version          integer NOT NULL DEFAULT 1,
  computed_version integer NOT NULL DEFAULT 0,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
-- A deleted group's key may be used again.
CREATE UNIQUE INDEX customer_group_key ON sale.customer_group (tenant_id, key) WHERE deleted_at IS NULL;

-- One row per account the rule matches or a person included/excluded by hand. Membership is
-- (matched and not excluded) or included; a row neither matched nor manual is removed.
CREATE TABLE sale.customer_group_member (
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  group_id   uuid NOT NULL REFERENCES sale.customer_group(id),
  record_id  text NOT NULL,                      -- Corteza account id (sale.crm_record)
  account_id uuid NOT NULL,                      -- the account's Lavin id (deal fields hold it)
  matched    boolean NOT NULL DEFAULT false,
  manual     text CHECK (manual IN ('include', 'exclude')),
  member     boolean GENERATED ALWAYS AS ((matched AND manual IS DISTINCT FROM 'exclude') OR manual = 'include') STORED,
  PRIMARY KEY (group_id, record_id)
);
CREATE INDEX customer_group_member_account ON sale.customer_group_member (tenant_id, record_id) WHERE member;
CREATE INDEX customer_group_member_deal ON sale.customer_group_member (group_id, account_id) WHERE member;
