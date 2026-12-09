-- 0060 — campaign cost entries (T-329, ADR-008 §2 `cost_entry`, PRD AT-15): money spent on a
-- campaign, or on one of its touchpoints, over a period; entered by hand or imported from CSV, each
-- with the source it came from (an invoice, an ad platform export…), so every cost figure of the
-- ROI report can name where it came from. The period is stored as instants: the start of its first
-- tenant-local day and the start of the day after its last one. Entries are append-only.
CREATE TABLE mktg.cost_entry (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  campaign_id      uuid NOT NULL REFERENCES mktg.campaign(id),
  touchpoint_id    uuid REFERENCES mktg.touchpoint(id),
  amount           numeric(18, 2) NOT NULL CHECK (amount >= 0),
  currency         char(3) NOT NULL,
  period_starts_at timestamptz NOT NULL,
  period_ends_at   timestamptz NOT NULL,
  source           text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 100),
  method           text NOT NULL CHECK (method IN ('manual', 'csv')),
  -- All rows of one CSV file share it; a manual entry has none.
  import_id        uuid,
  note             text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (period_ends_at > period_starts_at),
  CHECK ((method = 'csv') = (import_id IS NOT NULL))
);
CREATE INDEX cost_entry_campaign_idx ON mktg.cost_entry (tenant_id, campaign_id, period_starts_at);

-- Cost figures are evidence for the ROI report: the app adds entries, never changes or deletes them.
REVOKE UPDATE, DELETE ON mktg.cost_entry FROM lavin_app;
