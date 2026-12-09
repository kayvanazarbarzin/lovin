-- T-327 (PRD CNT-013, AT-15 provenance): performance of each published content target, collected
-- by the worker. One row per publication and metric. A measured value always carries where it
-- came from (`source`) and when (`fetched_at`); a metric without a source is stored as unknown
-- with the reason, never as 0. Rows copy the publication's unit, draft and target so the
-- marketing module reads and scopes them without joining content tables.
CREATE TABLE mktg.content_metric (
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  publication_id   uuid NOT NULL REFERENCES cntn.publication(id),
  draft_id         uuid NOT NULL,
  account_id       uuid NOT NULL,
  chat_id          text NOT NULL CHECK (char_length(chat_id) BETWEEN 1 AND 64),
  published_at     timestamptz NOT NULL,
  metric           text NOT NULL CHECK (metric IN ('impressions', 'clicks', 'leads', 'conversions')),
  value            bigint CHECK (value >= 0),
  source           text CHECK (source IN ('channel_api', 'short_link', 'crm')),
  reason           text CHECK (reason IN ('channel_statistics_unavailable', 'no_short_link',
                     'no_campaign')),
  fetched_at       timestamptz NOT NULL,
  PRIMARY KEY (publication_id, metric),
  CHECK ((value IS NOT NULL AND source IS NOT NULL AND reason IS NULL)
      OR (value IS NULL AND source IS NULL AND reason IS NOT NULL))
);
CREATE INDEX content_metric_draft_idx ON mktg.content_metric (tenant_id, draft_id);
