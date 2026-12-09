-- 0061 — `sale.report_export` (T-331, E16.F3): a CSV export of a dashboard table or drilldown,
-- built by the worker as the person who asked (their scope and field policies at build time),
-- stored in object storage and downloadable by that person through a short-lived signed URL until
-- `expires_at`; the worker then removes the file and marks the row `expired`. ADR-008 §3 keeps
-- analytics in the owning schemas: the exported records are sales data (`sale`).
CREATE TABLE sale.report_export (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  requested_by  uuid NOT NULL REFERENCES orgs.user_profile(id),
  report        text NOT NULL CHECK (report IN ('leads', 'deals', 'funnel', 'sources', 'campaigns',
                                                'velocity', 'loss_reasons', 'agents')),
  query         jsonb NOT NULL CHECK (jsonb_typeof(query) = 'object'),
  status        text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'done', 'failed', 'expired')),
  error         text CHECK (error IN ('EXPORT_FORBIDDEN', 'EXPORT_FAILED')),
  row_count     int CHECK (row_count >= 0),
  truncated     boolean NOT NULL DEFAULT false,
  object_key    text,
  attempts      int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  version       bigint NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  CHECK ((status = 'failed') = (error IS NOT NULL)),
  CHECK (status <> 'done' OR (object_key IS NOT NULL AND row_count IS NOT NULL
                              AND expires_at IS NOT NULL))
);
CREATE INDEX report_export_requester_idx ON sale.report_export (tenant_id, requested_by, created_at DESC);
CREATE INDEX report_export_queue_idx ON sale.report_export (tenant_id, updated_at)
  WHERE status IN ('queued', 'running');
CREATE INDEX report_export_expiry_idx ON sale.report_export (tenant_id, expires_at)
  WHERE status = 'done';
REVOKE DELETE ON sale.report_export FROM lavin_app;
