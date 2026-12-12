-- 0091 — Production sample evaluation (PRD EVL-008, T-524, ADR-009). A production call (one the
-- caller sends with a channel) records its prompt key, channel and team on the trace row. While
-- `feature.eval.production` is on, the gateway also keeps its question and answer in
-- `aiml.trace_exchange`: unredacted, so the sampler reads each row once, copies the sampled ones
-- redacted into `eval.production_sample`, and deletes every row it read. Sampled answers are judged
-- by scheduled runs of the tenant's production suite (one test case per sample, keyed by its id).
ALTER TABLE aiml.response_trace
  ADD COLUMN purpose text,
  ADD COLUMN channel text CHECK (channel ~ '^[a-z][a-z0-9_]{0,31}$'),
  ADD COLUMN team_id uuid;

CREATE TABLE aiml.trace_exchange (
  trace_id   uuid PRIMARY KEY REFERENCES aiml.response_trace(id),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  question   text NOT NULL,
  answer     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trace_exchange_by_tenant ON aiml.trace_exchange (tenant_id, created_at);

REVOKE UPDATE, TRUNCATE ON aiml.trace_exchange FROM lavin_app;
GRANT SELECT, INSERT, DELETE ON aiml.trace_exchange TO lavin_app;

CREATE TABLE eval.production_sample (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES orgs.tenant(id),
  trace_id          uuid NOT NULL UNIQUE,
  purpose           text,
  channel           text NOT NULL,
  team_id           uuid,
  model_version     text NOT NULL,
  prompt_version_id uuid,
  question          text NOT NULL,
  answer            text NOT NULL,
  answered_at       timestamptz NOT NULL,
  sampled_at        timestamptz NOT NULL DEFAULT now(),
  run_id            uuid REFERENCES eval.run(id)
);
CREATE INDEX production_sample_waiting ON eval.production_sample (tenant_id, sampled_at)
  WHERE run_id IS NULL;
CREATE INDEX production_sample_by_run ON eval.production_sample (run_id);

REVOKE DELETE, TRUNCATE ON eval.production_sample FROM lavin_app;
GRANT SELECT, INSERT, UPDATE ON eval.production_sample TO lavin_app;

-- a production suite's versions are made of samples, not typed or imported
ALTER TABLE eval.suite_version DROP CONSTRAINT suite_version_source_check,
  ADD CONSTRAINT suite_version_source_check
    CHECK (source IN ('manual', 'json', 'csv', 'production'));
