-- 0067 — EVAL runner (ADR-009 §1–2, T-405). A run is judged under one rubric version, may carry a
-- Brand Core snapshot for the Brand Voice judge, and has a budget ({tokens?, items?, seconds?}); the
-- eval-service stops it as `budget_exceeded` (`stop_reason` = which limit). One `run_item` per case:
-- the runner claims it with a lease (`lease_id` + `lease_until`, at most 2 attempts per round) and
-- writes the answer, checks, judgements and its final status in one transaction guarded by its
-- lease id, so each item finishes once. Retry re-queues failed items in a new `round`; judgements
-- of earlier rounds stay. Items and judgements are written only through the runner's guarded SQL.
-- Runs exist only in fresh databases so far (ADR-009, F5), so the rubric reference is required.
ALTER TABLE eval.run
  ADD COLUMN rubric_version_id uuid NOT NULL REFERENCES eval.rubric_version(id),
  ADD COLUMN budget jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(budget) = 'object'),
  ADD COLUMN brand_voice text CHECK (length(brand_voice) <= 20000),
  ADD COLUMN tokens_used bigint NOT NULL DEFAULT 0,
  ADD COLUMN started_at timestamptz,
  ADD COLUMN finished_at timestamptz,
  ADD COLUMN stop_reason text CHECK (stop_reason IN ('tokens', 'items', 'seconds'));

CREATE TABLE eval.run_item (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  run_id       uuid NOT NULL REFERENCES eval.run(id),
  case_id      uuid NOT NULL REFERENCES eval.test_case(id),
  ordinal      int NOT NULL CHECK (ordinal >= 1),
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  round        int NOT NULL DEFAULT 1 CHECK (round >= 1),
  attempt      int NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 2),
  lease_id     uuid,
  lease_until  timestamptz,
  answer       jsonb,
  checks       jsonb,
  outcome      text CHECK (outcome IN ('pass', 'fail', 'error')),
  score        numeric(5,4),
  critical     text[] NOT NULL DEFAULT '{}',
  error_code   text,
  tokens       int NOT NULL DEFAULT 0,
  latency_ms   int,
  finished_at  timestamptz,
  UNIQUE (run_id, ordinal),
  UNIQUE (run_id, case_id),
  CHECK ((status = 'running') = (lease_id IS NOT NULL))
);
CREATE INDEX run_item_open ON eval.run_item (run_id, ordinal) WHERE status IN ('queued', 'running');

CREATE TABLE eval.judgement (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  run_item_id     uuid NOT NULL REFERENCES eval.run_item(id),
  round           int NOT NULL,
  judge           text NOT NULL CHECK (judge IN ('expectation', 'faithfulness', 'brand_voice', 'safety')),
  status          text NOT NULL CHECK (status IN ('scored', 'skipped', 'judge_error')),
  score           smallint CHECK (score BETWEEN 1 AND 5),
  reason          text,
  flags           text[] NOT NULL DEFAULT '{}',
  error_code      text,
  output          text,
  trace_id        uuid,
  model_version   text,
  prompt_version  int NOT NULL,
  tokens          int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_item_id, round, judge),
  CHECK ((status = 'scored') = (score IS NOT NULL))
);

REVOKE UPDATE, DELETE, TRUNCATE ON eval.judgement FROM lavin_app;
GRANT SELECT, INSERT ON eval.judgement TO lavin_app;
GRANT SELECT, INSERT, UPDATE ON eval.run_item TO lavin_app;
