-- 0059 — brandguard (T-319, PRD CNT-006, E12.F5): one check per draft version, run when the
-- version goes to review. Deterministic checks (forbidden words, red lines, required legal text,
-- brand CTA, uncited claims, image licences) and a local-LLM tone check with a versioned rubric
-- (prompt `content.brandguard.tone`); each check keeps pass/warn/fail with its reasons. Approval
-- of a version whose check failed, or has not run yet, is refused.
CREATE TABLE cntn.brandguard_check (
  tenant_id             uuid NOT NULL REFERENCES orgs.tenant(id),
  draft_id              uuid NOT NULL,
  version_number        int NOT NULL,
  status                text NOT NULL CHECK (status IN ('pass', 'warn', 'fail')),
  checks                jsonb NOT NULL CHECK (jsonb_typeof(checks) = 'array'),
  brand_core_version_id uuid REFERENCES cntn.brand_core_version(id),
  -- prompt key/version, model version and trace of the tone check; null when it could not run
  rubric                jsonb CHECK (rubric IS NULL OR jsonb_typeof(rubric) = 'object'),
  checked_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id, version_number),
  FOREIGN KEY (draft_id, version_number) REFERENCES cntn.draft_version (draft_id, number)
);
