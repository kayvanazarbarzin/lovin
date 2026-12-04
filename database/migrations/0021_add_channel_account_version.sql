-- T-202 (ADR-005 §Channel 7, AT-14): every change of a channel account is a new version that starts
-- `pending`, is tested, and only then becomes `active` (the previous one `superseded`). A failed test
-- leaves the version `failed` and the active one untouched. `chnl.account` keeps the active copy the
-- drivers read; `config_version` there names it. Each version has its own credential secret, so a
-- rollback needs no secret from the caller.
CREATE TABLE chnl.account_version (
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  account_id     uuid NOT NULL REFERENCES chnl.account(id),
  version        int NOT NULL CHECK (version > 0),
  state          text NOT NULL DEFAULT 'pending'
                   CHECK (state IN ('pending','active','superseded','failed')),
  display_name   text NOT NULL,
  mode           text NOT NULL CHECK (mode IN ('webhook','polling')),
  credential_ref uuid NOT NULL REFERENCES conf.secret_ref(id),
  capabilities   jsonb NOT NULL DEFAULT '{}',
  test_result    jsonb,
  created_by     uuid REFERENCES orgs.user_profile(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  tested_at      timestamptz,
  PRIMARY KEY (account_id, version)
);
CREATE UNIQUE INDEX account_version_one_active ON chnl.account_version (account_id)
  WHERE state = 'active';
