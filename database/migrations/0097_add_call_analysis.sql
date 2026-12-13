-- 0097 — call analysis (T-523, PRD CTI-008 / AI-009, ADR-009; behind `feature.cti.call_analysis`).
-- One row per call transcript is both the work item (queued → running → done, lease, at most two
-- attempts, error code) and the result: a summary, the caller's sentiment and whether the call is a
-- complaint, read by the local model from the transcript's redacted text through the registered
-- prompt `cti.call_analysis`. A newer transcript version (a person's correction) queues it again.
-- A complaint only suggests a case: `decision` records what a person chose, and `case_id` the case
-- they opened (care.ticket, owned by the support module, so no foreign key across modules).
-- The row goes with its transcript: retention deletes it. EVAL runs may target `call_analysis` too.
CREATE TABLE call.analysis (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES orgs.tenant(id),
  transcript_id      uuid NOT NULL UNIQUE REFERENCES call.transcript(id),
  call_id            uuid NOT NULL REFERENCES call.call(id),
  status             text NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts           int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until        timestamptz,
  error              text,
  -- The transcript version to analyse (queued/running) or analysed (done).
  transcript_version int NOT NULL CHECK (transcript_version >= 1),
  summary            text,
  sentiment          text CHECK (sentiment IN ('positive', 'neutral', 'negative')),
  complaint          boolean,
  ai                 jsonb CHECK (ai IS NULL OR jsonb_typeof(ai) = 'object'),
  decision           text CHECK (decision IN ('case_opened', 'dismissed')),
  case_id            uuid,
  decided_by         uuid REFERENCES orgs.user_profile(id),
  decided_at         timestamptz,
  version            bigint NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'failed') = (error IS NOT NULL)),
  CHECK (status <> 'done' OR (summary IS NOT NULL AND sentiment IS NOT NULL AND complaint IS NOT NULL)),
  CHECK ((decision = 'case_opened') = (case_id IS NOT NULL)),
  CHECK ((decision IS NULL) = (decided_by IS NULL))
);
CREATE INDEX analysis_work ON call.analysis (updated_at) WHERE status IN ('queued', 'running');
CREATE INDEX analysis_call ON call.analysis (call_id);
CREATE INDEX analysis_case ON call.analysis (case_id) WHERE case_id IS NOT NULL;

-- EVAL runs may target the call analysis prompt (`call_analysis`: the API answers each golden case
-- with the prompt version's labels), so the gate can block a weaker version (ADR-009 §5).
ALTER TABLE eval.run DROP CONSTRAINT run_target_check;
ALTER TABLE eval.run ADD CONSTRAINT run_target_check
  CHECK (target->>'adapter' IN ('fixture', 'local_chat', 'channel_stub', 'call_analysis'));
