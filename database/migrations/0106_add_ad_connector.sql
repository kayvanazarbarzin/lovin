-- 0106 — ad platform connectors (T-508, MKT-008; owner 2026-12-16: set up by the system admin as a
-- generic HTTP template). One row per ad account whose connector was defined: the definition and
-- its secrets live in `conf.secret_ref` named `mktg.ad_connector.<ad account id>` (never returned),
-- this row holds the switch and the pull state. The worker pulls the account's daily figures into
-- `mktg.ad_metric` with label `api` while `enabled` (off by default: external services are optional
-- connectors); a failed pull counts in `failures` and waits until `retry_at` (exponential back-off).
CREATE TABLE mktg.ad_connector (
  ad_account_id  uuid PRIMARY KEY REFERENCES mktg.ad_account(id),
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  enabled        boolean NOT NULL DEFAULT false,
  health         text NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown', 'up', 'down')),
  -- A short code (`unreachable`, `401`, `invalid_answer`, `unknown_ad_sets:3` …), never a secret.
  health_detail  text CHECK (char_length(health_detail) <= 200),
  checked_at     timestamptz,
  pulled_at      timestamptz,
  -- The last day the last successful pull covered (tenant-local, like `ad_metric.day`).
  synced_through date,
  failures       integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  retry_at       timestamptz,
  updated_by     uuid REFERENCES orgs.user_profile(id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ad_connector_enabled_idx ON mktg.ad_connector (tenant_id) WHERE enabled;
