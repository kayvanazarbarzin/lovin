-- 0064 — schema `eval` (ADR-009, T-402): golden sets. A suite belongs to a business unit and an
-- owner; every edit or import adds an immutable `suite_version` with its own copy of the cases, so
-- a run (T-405) always names exactly what it was scored against. `suite.version` is the row's
-- optimistic-lock counter (ETag); `current_version` is the newest version number (0 = no cases yet).
-- Versions and cases are never changed or deleted: the app role may only read and insert them.
CREATE SCHEMA eval;

CREATE TABLE eval.suite (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_-]{1,63}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  business_unit_id uuid NOT NULL REFERENCES orgs.business_unit(id),
  owner_id         uuid NOT NULL REFERENCES orgs.user_profile(id),
  current_version  int NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key)
);

CREATE TABLE eval.suite_version (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  suite_id    uuid NOT NULL REFERENCES eval.suite(id),
  number      int NOT NULL CHECK (number >= 1),
  source      text NOT NULL CHECK (source IN ('manual','json','csv')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  case_count  int NOT NULL CHECK (case_count >= 1),
  created_by  uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (suite_id, number)
);

-- `case` is an SQL keyword, hence `test_case`. `key` names the same case across versions; `turns`
-- is the conversation sent to the target, ending with the user's message.
CREATE TABLE eval.test_case (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES orgs.tenant(id),
  suite_version_id  uuid NOT NULL REFERENCES eval.suite_version(id),
  ordinal           int NOT NULL CHECK (ordinal >= 1),
  key               text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
  category          text NOT NULL,
  turns             jsonb NOT NULL CHECK (jsonb_typeof(turns) = 'array'),
  expected          text NOT NULL,
  failure_signals   text[] NOT NULL DEFAULT '{}',
  must_include      text[] NOT NULL DEFAULT '{}',
  must_not_include  text[] NOT NULL DEFAULT '{}',
  weight            numeric(6,2) NOT NULL DEFAULT 1 CHECK (weight > 0),
  UNIQUE (suite_version_id, ordinal),
  UNIQUE (suite_version_id, key)
);

GRANT USAGE ON SCHEMA eval TO lavin_app;
GRANT SELECT, INSERT, UPDATE ON eval.suite TO lavin_app;
GRANT SELECT, INSERT ON eval.suite_version, eval.test_case TO lavin_app;
-- Later EVAL tables (runs, judgements, labels) get read/insert/update; DELETE only where granted.
ALTER DEFAULT PRIVILEGES FOR ROLE lavin_migrator IN SCHEMA eval
  GRANT SELECT, INSERT, UPDATE ON TABLES TO lavin_app;
