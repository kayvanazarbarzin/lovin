-- 0068 — EVAL baseline (ADR-009 §1, §5, PRD EVL-005, T-406). The approved run a suite's regression
-- gate compares against: each judge's mean may drop by at most the rubric's tolerance. Approval
-- needs `eval.release.approve` by someone other than the run's starter, and the run must itself
-- pass the gate's own checks (finished, no critical failure, enough cases). Append-only: the
-- suite's current baseline is its newest row, so every earlier approval stays on record.
CREATE TABLE eval.baseline (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  suite_id     uuid NOT NULL REFERENCES eval.suite(id),
  run_id       uuid NOT NULL REFERENCES eval.run(id),
  approved_by  uuid NOT NULL REFERENCES orgs.user_profile(id),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX baseline_current ON eval.baseline (tenant_id, suite_id, created_at DESC);
-- the activation gate looks up a prompt version's newest finished run
CREATE INDEX run_by_prompt_version ON eval.run ((target->>'prompt_version_id'), finished_at DESC)
  WHERE target ? 'prompt_version_id';

REVOKE UPDATE, DELETE, TRUNCATE ON eval.baseline FROM lavin_app;
GRANT SELECT, INSERT ON eval.baseline TO lavin_app;
