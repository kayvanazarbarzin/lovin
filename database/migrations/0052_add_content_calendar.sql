-- 0052 — shared Jalali calendar (PRD MKT-004, CNT-010, T-323). A review keeps the publication time
-- chosen at the schedule step, changed only by BPM-CONTENT-01 moves (a calendar reschedule is the
-- publish task's `rescheduled` or `reapproval` outcome; the latter keeps the requested time while
-- brand/legal approval looks again). Drafts made in batch from ideas for a campaign keep both
-- references: the idea (origin) and the campaign (ADR-008 §1 "campaign ref").
ALTER TABLE cntn.review ADD COLUMN publish_at timestamptz;
CREATE INDEX review_publish_idx ON cntn.review (tenant_id, publish_at)
  WHERE publish_at IS NOT NULL;

ALTER TABLE cntn.draft
  ADD COLUMN campaign_id uuid REFERENCES mktg.campaign(id),
  ADD COLUMN idea_id uuid REFERENCES cntn.idea(id);
CREATE INDEX draft_campaign_idx ON cntn.draft (campaign_id) WHERE campaign_id IS NOT NULL;

CREATE INDEX touchpoint_schedule_idx ON mktg.touchpoint (tenant_id, scheduled_at)
  WHERE scheduled_at IS NOT NULL;
