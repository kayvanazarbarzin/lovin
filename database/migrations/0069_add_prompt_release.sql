-- 0069 — AI change release (BPM-AI-CHANGE-01, PRD E2E-04, ADR-004 §6, ADR-009 §5, T-407). A candidate
-- prompt version is released through the process: its golden-set run (`eval_run_id`, started with
-- the proposer's access) must pass the EVAL gate, an AI owner other than the author approves, then
-- the chat core serves it to `share` % of users/conversations (or a pilot team) stage by stage
-- (`stages`, the last one 100 = activation), each stage watched for `monitor.window_seconds`;
-- a breach rolls back to the version that was active before (`previous_id`). One open release per
-- prompt key. `last_check` keeps the last monitoring metrics; `last_job_id` makes a retried stage
-- job harmless. Status history = audit rows + `ai.release.changed.v1` events.
CREATE TABLE aiml.prompt_release (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES orgs.tenant(id),
  prompt_key          text NOT NULL,
  candidate_id        uuid NOT NULL REFERENCES aiml.prompt_version(id),
  previous_id         uuid REFERENCES aiml.prompt_version(id),
  suite_id            uuid NOT NULL,
  eval_run_id         uuid NOT NULL,
  status              text NOT NULL DEFAULT 'evaluating'
                      CHECK (status IN ('evaluating', 'awaiting_approval', 'approved', 'staged',
                                        'released', 'rolled_back', 'rejected')),
  stages              smallint[] NOT NULL
                      CHECK (cardinality(stages) BETWEEN 1 AND 5 AND stages[cardinality(stages)] = 100
                             AND 0 < ALL (stages)),
  stage               smallint NOT NULL DEFAULT 0 CHECK (stage >= 0),
  share               smallint NOT NULL DEFAULT 0 CHECK (share BETWEEN 0 AND 100),
  stage_started_at    timestamptz,
  monitor             jsonb NOT NULL CHECK (jsonb_typeof(monitor) = 'object'),
  pilot_team_id       uuid,
  process_instance_id text UNIQUE,
  proposed_by         uuid NOT NULL REFERENCES orgs.user_profile(id),
  approved_by         uuid REFERENCES orgs.user_profile(id),
  reason              text CHECK (length(reason) <= 2000),
  last_check          jsonb,
  last_job_id         text,
  version             bigint NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX prompt_release_open ON aiml.prompt_release (tenant_id, prompt_key)
  WHERE status IN ('evaluating', 'awaiting_approval', 'approved', 'staged');
-- monitoring counts a version's answers in its stage window
CREATE INDEX response_trace_by_prompt ON aiml.response_trace (prompt_version_id, created_at)
  WHERE prompt_version_id IS NOT NULL;

REVOKE DELETE, TRUNCATE ON aiml.prompt_release FROM lavin_app;
GRANT SELECT, INSERT, UPDATE ON aiml.prompt_release TO lavin_app;
