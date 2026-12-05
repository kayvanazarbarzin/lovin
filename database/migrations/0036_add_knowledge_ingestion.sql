-- T-304 knowledge ingestion (ADR-004 §3). An uploaded file lives in object storage (`object_key`);
-- each upload of a document bumps `version` and sets `status` back to `pending`. The worker parses
-- the file, writes the chunks of that version in one transaction with `status = 'indexed'` and
-- removes chunks of older versions; a file it cannot read becomes `failed` with `failure_reason`.
ALTER TABLE know.document
  ADD COLUMN object_key     text,
  ADD COLUMN file_type      text CHECK (file_type IN ('pdf','docx','md','html','csv')),
  ADD COLUMN failure_reason text,
  ADD COLUMN created_by     uuid,
  ADD COLUMN updated_at     timestamptz NOT NULL DEFAULT now();

CREATE INDEX knowledge_document_pending ON know.document (created_at) WHERE status = 'pending';
