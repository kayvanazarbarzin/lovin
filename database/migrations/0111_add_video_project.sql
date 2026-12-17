-- 0111 — video projects (T-555, ADR-013 items 1, 2, 4, 5; behind `feature.content.video_edit`). A
-- project belongs to one business unit and holds a timeline (≤ 8 tracks of clips, images, text
-- cards and audio; checked by the API) for one output preset. The media worker renders it as a
-- `preview` (360p) or `compose` (final) job: such a job names the project instead of one asset, and
-- its params keep the timeline as it was when asked. A tenant runs one of these heavy jobs at a time
-- (the partial unique index; a second one waits in the queue). The output asset lists every source
-- asset version it was made from in `cntn.asset_source`.
CREATE TABLE cntn.video_project (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  owner_id         uuid NOT NULL REFERENCES orgs.user_profile(id),
  title            text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  preset           text NOT NULL CHECK (preset IN ('9:16', '1:1', '16:9')),
  timeline         jsonb NOT NULL CHECK (jsonb_typeof(timeline) = 'object'),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX video_project_by_unit ON cntn.video_project (business_unit_id, updated_at);

ALTER TABLE cntn.media_job
  ALTER COLUMN asset_id DROP NOT NULL,
  ALTER COLUMN asset_version DROP NOT NULL,
  ADD COLUMN video_project_id uuid REFERENCES cntn.video_project(id);
ALTER TABLE cntn.media_job DROP CONSTRAINT media_job_kind_check;
ALTER TABLE cntn.media_job ADD CONSTRAINT media_job_kind_check
  CHECK (kind IN ('probe', 'clips', 'frames', 'transcode', 'cover', 'transcript', 'burn_in',
                  'preview', 'compose'));
ALTER TABLE cntn.media_job ADD CONSTRAINT media_job_source_check CHECK (
  CASE WHEN kind IN ('preview', 'compose')
       THEN video_project_id IS NOT NULL AND asset_id IS NULL AND asset_version IS NULL
       ELSE video_project_id IS NULL AND asset_id IS NOT NULL AND asset_version IS NOT NULL END);
CREATE INDEX media_job_project_idx ON cntn.media_job (video_project_id, created_at)
  WHERE video_project_id IS NOT NULL;
CREATE UNIQUE INDEX media_job_heavy_running_idx ON cntn.media_job (tenant_id)
  WHERE status = 'running' AND kind IN ('preview', 'compose');

CREATE TABLE cntn.asset_source (
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  asset_id        uuid NOT NULL REFERENCES cntn.asset(id),
  source_asset_id uuid NOT NULL,
  source_version  int NOT NULL,
  PRIMARY KEY (asset_id, source_asset_id, source_version),
  FOREIGN KEY (source_asset_id, source_version) REFERENCES cntn.asset_version (asset_id, number)
);
CREATE INDEX asset_source_by_source ON cntn.asset_source (source_asset_id);
