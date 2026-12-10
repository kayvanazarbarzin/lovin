-- 0071 — Human labels and judge calibration (ADR-009 §1, PRD EVL-007, T-409). A label is a person's
-- verdict on one judge's question for one run item (pass/fail, optional 1–5 score, note). Labels
-- are append-only: a new label for the same item and judge supersedes the earlier one for the
-- agreement report, the history stays, and the judge's stored judgement is never changed. A rubric
-- version made from a calibration names the labelled run it was calibrated on.
CREATE TABLE eval.label (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  run_item_id  uuid NOT NULL REFERENCES eval.run_item(id),
  judge        text NOT NULL CHECK (judge IN ('expectation', 'faithfulness', 'brand_voice', 'safety')),
  verdict      text NOT NULL CHECK (verdict IN ('pass', 'fail')),
  score        smallint CHECK (score BETWEEN 1 AND 5),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  created_by   uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX label_by_item ON eval.label (run_item_id, judge, created_at DESC);

REVOKE UPDATE, DELETE, TRUNCATE ON eval.label FROM lavin_app;
GRANT SELECT, INSERT ON eval.label TO lavin_app;

ALTER TABLE eval.rubric_version ADD COLUMN calibration_run_id uuid REFERENCES eval.run(id);
