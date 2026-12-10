-- 0065 — EVAL runs (ADR-009 §1–3, T-403): one row per run of a suite version against a target.
-- `target` = { adapter: fixture | local_chat | channel_stub, prompt_version_id?, answers? } (fixture
-- answers by case key). `started_by` is the user whose access a `local_chat` target answers with.
-- Items, budget and counters come with the runner (T-405); rubric and judgements with T-404.
CREATE TABLE eval.run (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  suite_id         uuid NOT NULL REFERENCES eval.suite(id),
  suite_version_id uuid NOT NULL REFERENCES eval.suite_version(id),
  target           jsonb NOT NULL CHECK (target->>'adapter' IN ('fixture','local_chat','channel_stub')),
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued','running','paused','cancelled','budget_exceeded',
                                     'completed','failed')),
  started_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  version          bigint NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX run_by_suite ON eval.run (tenant_id, suite_id, created_at DESC);
