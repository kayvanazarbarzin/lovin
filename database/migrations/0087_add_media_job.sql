-- 0087 — media jobs (T-516, CNT-011/012, ADR-010 §3–4): the queue rows of the sandboxed FFmpeg
-- media worker — probe, clips by time range (optional 9:16 crop), frames, transcode to WebM — on
-- one version of a content asset. A job is claimed with a lease; a job whose runner died is taken
-- again once, then fails with its error. Outputs become new assets that name their source
-- (`derived_from`) and the job that made them. Behind `feature.content.media`.
CREATE TABLE cntn.media_job (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  asset_id         uuid NOT NULL REFERENCES cntn.asset(id),
  asset_version    int NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('probe', 'clips', 'frames', 'transcode')),
  params           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts         int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until      timestamptz,
  error            text,
  result           jsonb,
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (asset_id, asset_version) REFERENCES cntn.asset_version (asset_id, number),
  CHECK ((status = 'failed') = (error IS NOT NULL))
);
CREATE INDEX media_job_queue_idx ON cntn.media_job (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX media_job_asset_idx ON cntn.media_job (asset_id, created_at);

ALTER TABLE cntn.asset
  ADD COLUMN derived_from uuid REFERENCES cntn.asset(id),
  ADD COLUMN media_job_id uuid REFERENCES cntn.media_job(id);
