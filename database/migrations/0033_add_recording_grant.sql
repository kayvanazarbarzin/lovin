-- T-218 call recordings (ADR-005 §CTI 6, AT-18). The cti-gateway copies a PBX recording into the
-- object store sealed with its own random key (AES-256-GCM); the key is stored wrapped by the KEK
-- (`kek_id`, `wrapped_dek`). The retention job removes the stored copy after `retain_until` and
-- sets `deleted_at`; the row stays because cases and the audit trail reference it.
ALTER TABLE call.recording
  ADD COLUMN kek_id      text,
  ADD COLUMN wrapped_dek bytea,
  ADD COLUMN created_at  timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN deleted_at  timestamptz,
  ADD CONSTRAINT recording_sealed_copy
    CHECK (storage = 'pbx' OR (kek_id IS NOT NULL AND wrapped_dek IS NOT NULL)),
  ADD CONSTRAINT recording_call_locator UNIQUE (call_id, locator);
CREATE INDEX recording_pending_copy ON call.recording (created_at)
  WHERE storage = 'pbx' AND deleted_at IS NULL;
CREATE INDEX recording_retention ON call.recording (retain_until) WHERE deleted_at IS NULL;

-- One-time download links: only the SHA-256 of the random token is stored. Using a link sets
-- `used_at` in the same statement that checks it, so a link works once and only before expiry.
CREATE TABLE call.recording_grant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  recording_id  uuid NOT NULL REFERENCES call.recording(id),
  token_hash    bytea NOT NULL UNIQUE,
  issued_to     text NOT NULL,                       -- actor id (user profile or service client)
  disposition   text NOT NULL CHECK (disposition IN ('inline', 'attachment')),
  issued_at     timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz
);
