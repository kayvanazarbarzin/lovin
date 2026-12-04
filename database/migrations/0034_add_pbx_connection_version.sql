-- T-219 PBX admin panel (CTI-001, AT-14 pattern). An admin edit never touches the operational row:
-- it adds a `pending` version; a passing connection test copies it onto `call.pbx_connection` (the
-- row the cti-gateway reads) and supersedes the previous one, a failing test marks only the pending
-- version `failed`. AMI credentials of a version are their own conf.secret_ref rows.
-- Tests run in the cti-gateway (the only process on the phone network) unless the tenant setting
-- `cti.connection_test_mode` = 'api': the API sets `test_requested_at`, a gateway claims the version
-- (`test_claimed_at`) and writes the raw `test_result`; the API then applies it under the lock.
ALTER TABLE call.pbx_connection ADD COLUMN config_version int NOT NULL DEFAULT 0;

CREATE TABLE call.pbx_connection_version (
  tenant_id         uuid NOT NULL REFERENCES orgs.tenant(id),
  connection_id     uuid NOT NULL REFERENCES call.pbx_connection(id),
  version           int NOT NULL CHECK (version > 0),
  state             text NOT NULL DEFAULT 'pending'
                    CHECK (state IN ('pending','active','superseded','failed')),
  host              text NOT NULL CHECK (host ~ '^[A-Za-z0-9.:_-]{1,253}$'),
  port              int NOT NULL CHECK (port BETWEEN 1 AND 65535),
  tls               boolean NOT NULL,
  timezone          text NOT NULL,
  inbound_contexts  text[] NOT NULL DEFAULT '{}',
  outbound_context  text NOT NULL CHECK (outbound_context ~ '^[A-Za-z0-9_-]{1,64}$'),
  events_cred_ref   uuid NOT NULL REFERENCES conf.secret_ref(id),
  control_cred_ref  uuid REFERENCES conf.secret_ref(id),
  test_requested_at timestamptz,
  test_claimed_at   timestamptz,
  test_result       jsonb,
  tested_at         timestamptz,
  created_by        uuid REFERENCES orgs.user_profile(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id, version)
);
CREATE UNIQUE INDEX pbx_connection_version_one_active ON call.pbx_connection_version (connection_id)
  WHERE state = 'active';
CREATE INDEX pbx_connection_version_test_queue ON call.pbx_connection_version (test_requested_at)
  WHERE state = 'pending' AND test_requested_at IS NOT NULL AND test_claimed_at IS NULL;
