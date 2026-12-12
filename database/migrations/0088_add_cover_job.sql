-- 0088 — covers (T-519, CNT-012): a media job may be a cover — a template's text layers drawn by
-- the Lavin worker over a background image or video frame, composed in the sandboxed media worker
-- at each requested size. The job's params keep the resolved layout, layers and the brand guard
-- checks made when it was asked for.
ALTER TABLE cntn.media_job DROP CONSTRAINT media_job_kind_check;
ALTER TABLE cntn.media_job ADD CONSTRAINT media_job_kind_check
  CHECK (kind IN ('probe', 'clips', 'frames', 'transcode', 'cover'));
