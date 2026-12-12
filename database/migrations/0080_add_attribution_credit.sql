-- 0080 — attribution credits (T-506, MKT-008, SALE-010, ADR-008 §2 amendment 2): per tenant,
-- model and won deal, the share of the deal's amount credited to each campaign and channel (the UTM
-- source of the touch, '' = none) by the touches of the deal's person inside the lookback window
-- before the win. The table is derived: every refresh replaces a tenant's rows in one transaction,
-- and `attribution_refresh` says when and with which settings it was last computed. Each deal's
-- credits of one model sum to its amount (to the cent).
CREATE TABLE mktg.attribution_credit (
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  model          text NOT NULL
                 CHECK (model IN ('first_touch', 'last_touch', 'linear', 'time_decay',
                                  'position_based')),
  deal_record_id text NOT NULL,
  campaign_id    uuid NOT NULL REFERENCES mktg.campaign(id),
  channel        text NOT NULL CHECK (char_length(channel) <= 200),
  credit         numeric(18, 2) NOT NULL,
  share          numeric(9, 6) NOT NULL CHECK (share > 0 AND share <= 1),
  touches        int NOT NULL CHECK (touches > 0),
  won_at         timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, model, deal_record_id, campaign_id, channel)
);
CREATE INDEX attribution_credit_campaign_idx
  ON mktg.attribution_credit (tenant_id, model, campaign_id);

CREATE TABLE mktg.attribution_refresh (
  tenant_id      uuid PRIMARY KEY REFERENCES orgs.tenant(id),
  refreshed_at   timestamptz NOT NULL,
  lookback_days  int NOT NULL CHECK (lookback_days > 0),
  half_life_days int NOT NULL CHECK (half_life_days > 0),
  deals          int NOT NULL CHECK (deals >= 0),
  credited_deals int NOT NULL CHECK (credited_deals >= 0)
);
