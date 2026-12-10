-- 0074 — Knowledge gate (T-421, ADR-009 §5, EVL-005). With tenant setting `eval.knowledge_gate` on,
-- an indexed document version waits (`pending_eval`) with its chunks flagged `pending_eval`, beside
-- the chunks of the version that keeps serving, until a run of the gate suite decides: pass → the
-- waiting chunks become the live ones; fail → they are removed and the document is `eval_failed`
-- while the previous version keeps answering. `gate_run_id` is the run that covers the version (one
-- run covers every version that waited before it started). Retrieval skips `pending_eval` chunks
-- except in such a run (`eval.run.knowledge_candidates`), which must see what it judges.
ALTER TABLE know.document DROP CONSTRAINT document_status_check;
ALTER TABLE know.document ADD CONSTRAINT document_status_check
  CHECK (status IN ('pending', 'indexed', 'failed', 'archived', 'pending_eval', 'eval_failed'));
ALTER TABLE know.document ADD COLUMN gate_run_id uuid REFERENCES eval.run (id);
-- Who uploaded the current version (a failed gate notifies them); `created_by` is the first upload.
ALTER TABLE know.document ADD COLUMN uploaded_by uuid;
UPDATE know.document SET uploaded_by = created_by;

ALTER TABLE know.chunk ADD COLUMN pending_eval boolean NOT NULL DEFAULT false;

ALTER TABLE eval.run ADD COLUMN knowledge_candidates boolean NOT NULL DEFAULT false;

CREATE INDEX knowledge_document_gate ON know.document (tenant_id) WHERE status = 'pending_eval';
