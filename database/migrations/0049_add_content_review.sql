-- 0049 — content approval cycles (PRD MKT-005, AT-16, T-316). A review is one run of
-- BPM-CONTENT-01 for one draft: it names the version under review (a resubmission after rework
-- moves it to the newer version) and mirrors the process stage. A draft has at most one open
-- review; a new version saved while a review is in review/approval/approved/scheduled supersedes
-- it (its process is cancelled) and opens a new one, so an approved version stays frozen. Every
-- decision is an append-only step with its actor and, for a rework request, the reason. A writer
-- may withdraw a draft sent back for rework, which closes the review.
CREATE TABLE cntn.review (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES orgs.tenant(id),
  draft_id            uuid NOT NULL REFERENCES cntn.draft(id),
  version_number      int NOT NULL,
  status              text NOT NULL CHECK (status IN ('in_review', 'in_approval', 'changes_requested',
                        'approved', 'scheduled', 'published', 'exported', 'superseded',
                        'withdrawn')),
  process_instance_id text,
  submitted_by        uuid NOT NULL REFERENCES orgs.user_profile(id),
  version             bigint NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (draft_id, version_number) REFERENCES cntn.draft_version (draft_id, number)
);
CREATE UNIQUE INDEX review_open_idx ON cntn.review (draft_id)
  WHERE status NOT IN ('published', 'exported', 'superseded', 'withdrawn');
CREATE UNIQUE INDEX review_process_idx ON cntn.review (process_instance_id);
CREATE INDEX review_draft_idx ON cntn.review (draft_id, created_at DESC);

CREATE TABLE cntn.review_step (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  review_id      uuid NOT NULL REFERENCES cntn.review(id),
  version_number int NOT NULL,
  step           text NOT NULL CHECK (step IN ('submit', 'review', 'approve', 'revise', 'schedule',
                   'publish', 'supersede')),
  outcome        text NOT NULL CHECK (char_length(outcome) BETWEEN 1 AND 40),
  reason         text CHECK (char_length(reason) BETWEEN 1 AND 2000),
  actor_id       uuid NOT NULL REFERENCES orgs.user_profile(id),
  -- clock time, so steps keep their order even inside one transaction
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX review_step_review_idx ON cntn.review_step (review_id, created_at);

-- Decisions are history: the application may add steps, never change or remove them.
REVOKE UPDATE, DELETE ON cntn.review_step FROM lavin_app;
