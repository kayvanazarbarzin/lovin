-- 0066 — EVAL rubrics (ADR-009 §1, §4, T-404): numbered, immutable rubric versions per suite —
-- judges (weight, pass mark, critical; Safety always critical), deterministic checks (weight,
-- critical), length range, language, pass share and the gate's tolerance. The API stores the
-- rubric as validated by `@lavin/eval-service` with every default filled in, so a stored version
-- keeps its meaning when code defaults change. The app role may only read and insert.
CREATE TABLE eval.rubric_version (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES orgs.tenant(id),
  suite_id    uuid NOT NULL REFERENCES eval.suite(id),
  number      int NOT NULL CHECK (number >= 1),
  rubric      jsonb NOT NULL CHECK (jsonb_typeof(rubric) = 'object'),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by  uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (suite_id, number)
);

REVOKE UPDATE, DELETE, TRUNCATE ON eval.rubric_version FROM lavin_app;
GRANT SELECT, INSERT ON eval.rubric_version TO lavin_app;
