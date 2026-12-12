-- 0078 — sales forecast (T-504, ADR-006 §11): the weekly snapshot behind a quota's trend line, and
-- the forecast as a CSV of the report export job. A snapshot holds one quota owner's figures of
-- the quota period running that week (an owner's quotas never overlap, so there is at most one);
-- the worker rewrites the row of the current week until the week ends. `week_start` is the
-- Saturday that starts the week in the tenant's time zone. Amounts are the deal amounts of the
-- quota's responsible team (numeric, two decimals); `target_amount` copies the quota's target.
CREATE TABLE sale.forecast_snapshot (
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  owner_type     text NOT NULL CHECK (owner_type IN ('user', 'team', 'territory', 'group')),
  owner_id       uuid NOT NULL,
  week_start     date NOT NULL,
  quota_id       uuid NOT NULL REFERENCES sale.quota(id),
  target_amount  numeric(20,2) NOT NULL CHECK (target_amount > 0),
  currency       text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  closed_won     numeric(20,2) NOT NULL CHECK (closed_won >= 0),
  weighted       numeric(20,2) NOT NULL CHECK (weighted >= 0),
  commit_amount  numeric(20,2) NOT NULL CHECK (commit_amount >= 0),
  best_case      numeric(20,2) NOT NULL CHECK (best_case >= 0),
  pipeline       numeric(20,2) NOT NULL CHECK (pipeline >= 0),
  taken_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, owner_type, owner_id, week_start)
);
CREATE INDEX forecast_snapshot_quota ON sale.forecast_snapshot (quota_id, week_start);

ALTER TABLE sale.report_export DROP CONSTRAINT report_export_report_check;
ALTER TABLE sale.report_export ADD CONSTRAINT report_export_report_check
  CHECK (report IN ('leads', 'deals', 'funnel', 'sources', 'campaigns', 'velocity',
                    'loss_reasons', 'agents', 'forecast'));
