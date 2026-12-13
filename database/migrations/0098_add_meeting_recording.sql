-- T-543 (E17 P1, ADR-007 implementation note): meeting recordings. Jibri writes each recording as
-- an MP4 into a session folder; the worker copies it into the object store sealed with its own
-- random key (AES-256-GCM, streamed: `iv | ciphertext | tag`), the key wrapped by the KEK
-- (`kek_id`, `wrapped_dek`), then deletes the folder. `source` (`<session>/<file>`) keeps a copy
-- from being stored twice. After `retain_until` (tenant setting meet.recording_retention_days)
-- the retention job removes the stored copy and sets `deleted_at`; the row stays for the audit
-- trail. Recordings follow the meeting's scope (team / business unit / organiser).
CREATE TABLE meet.recording (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  meeting_id   uuid NOT NULL REFERENCES meet.meeting(id),
  source       text NOT NULL UNIQUE,
  locator      text NOT NULL UNIQUE,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  kek_id       text NOT NULL,
  wrapped_dek  bytea NOT NULL,
  recorded_at  timestamptz NOT NULL,
  retain_until timestamptz NOT NULL,
  deleted_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recording_by_meeting ON meet.recording (tenant_id, meeting_id);
CREATE INDEX recording_listing ON meet.recording (tenant_id, recorded_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX recording_retention ON meet.recording (retain_until) WHERE deleted_at IS NULL;
