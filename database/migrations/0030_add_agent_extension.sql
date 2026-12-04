-- T-215 (ADR-005 §CTI 5): which user answers which extension of a PBX connection (admin-set), so a
-- ringing extension pops the call to that agent only. `call.leg.ringing_at` is set once when a dial
-- to the leg's extension begins; it guards `call.ringing.v1` against replayed AMI events.
CREATE TABLE call.agent_extension (
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  connection_id uuid NOT NULL REFERENCES call.pbx_connection(id),
  extension     text NOT NULL CHECK (extension ~ '^[0-9A-Za-z*#+_-]{1,32}$'),
  user_id       uuid NOT NULL REFERENCES orgs.user_profile(id),
  PRIMARY KEY (connection_id, extension)
);
CREATE INDEX agent_extension_user ON call.agent_extension (tenant_id, user_id);

ALTER TABLE call.leg ADD COLUMN ringing_at timestamptz;
