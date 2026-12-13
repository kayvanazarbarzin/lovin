-- 0096 — call transcripts (T-522, PRD CTI-008, ADR-010 §3–5; behind `feature.cti.transcription`).
-- One row per sealed recording is both the work item (queued → running → review, lease, at most two
-- attempts, error code) and the transcript (current version, review). Versions hold only redacted
-- text: the speech-to-text result (origin `stt`) and each correction a person saves (`person`).
-- A transcript follows its recording: retention removes its versions and marks it `deleted`.
CREATE TABLE call.transcript (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  recording_id    uuid NOT NULL UNIQUE REFERENCES call.recording(id),
  call_id         uuid NOT NULL REFERENCES call.call(id),
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'review', 'reviewed', 'failed', 'deleted')),
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until     timestamptz,
  error           text,
  current_version int NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  version         bigint NOT NULL DEFAULT 1,
  ai              jsonb CHECK (ai IS NULL OR jsonb_typeof(ai) = 'object'),
  reviewed_by     uuid REFERENCES orgs.user_profile(id),
  reviewed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  CHECK ((status = 'failed') = (error IS NOT NULL)),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
CREATE INDEX transcript_work ON call.transcript (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX transcript_review ON call.transcript (tenant_id, created_at) WHERE status = 'review';

CREATE TABLE call.transcript_version (
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  transcript_id uuid NOT NULL REFERENCES call.transcript(id),
  number        int NOT NULL CHECK (number >= 1),
  segments      jsonb NOT NULL CHECK (jsonb_typeof(segments) = 'array'),
  origin        text NOT NULL CHECK (origin IN ('stt', 'person')),
  redactions    int NOT NULL DEFAULT 0 CHECK (redactions >= 0),
  created_by    uuid REFERENCES orgs.user_profile(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (transcript_id, number),
  CHECK ((origin = 'person') = (created_by IS NOT NULL))
);
