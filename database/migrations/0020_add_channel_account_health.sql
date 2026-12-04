-- T-201: liveness of a channel account, written by the worker's health job. Kept apart from `status`
-- (admin enablement): a `down` account stays configured and is retried, it is not disabled.
ALTER TABLE chnl.account
  ADD COLUMN health text NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown','up','down')),
  ADD COLUMN health_checked_at timestamptz,
  ADD COLUMN health_detail text;
