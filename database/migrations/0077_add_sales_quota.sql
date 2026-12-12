-- 0077 — Sales territories and quotas (T-503, SALE-010, ADR-006 §10, owner 2026-12-11/12).
-- A territory is a tenant-wide set of customer groups; a deal belongs to every territory whose
-- groups hold the deal's account, derived on read from `sale.customer_group_member`, so it moves
-- with the account's membership. A quota is a target for one owner (user, team, territory or
-- customer group) over one Jalali month or quarter of the tenant's time zone, stored as UTC
-- bounds. `team_id` is the team responsible for the quota and carries the team scope.
CREATE TABLE sale.territory (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  group_ids  uuid[] NOT NULL CHECK (cardinality(group_ids) BETWEEN 1 AND 20),
  version    integer NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
-- A deleted territory's name may be used again.
CREATE UNIQUE INDEX territory_name ON sale.territory (tenant_id, name) WHERE deleted_at IS NULL;

CREATE TABLE sale.quota (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  team_id       uuid NOT NULL REFERENCES orgs.team(id),
  owner_type    text NOT NULL CHECK (owner_type IN ('user', 'team', 'territory', 'group')),
  owner_id      uuid NOT NULL,
  period_kind   text NOT NULL CHECK (period_kind IN ('month', 'quarter')),
  period_year   integer NOT NULL CHECK (period_year BETWEEN 1300 AND 1600),  -- Jalali year
  period_number integer NOT NULL CHECK (period_number BETWEEN 1 AND 12),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  target_amount numeric(20, 2) NOT NULL CHECK (target_amount > 0),
  currency      text NOT NULL DEFAULT 'IRR' CHECK (currency ~ '^[A-Z]{3}$'),
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CHECK (ends_at > starts_at),
  CHECK (period_kind = 'month' OR period_number <= 4)
);
-- Overlaps are refused by the API under a per-owner advisory lock (no btree_gist extension).
CREATE INDEX quota_owner ON sale.quota (tenant_id, owner_type, owner_id, starts_at)
  WHERE deleted_at IS NULL;
CREATE INDEX quota_team ON sale.quota (tenant_id, team_id) WHERE deleted_at IS NULL;
