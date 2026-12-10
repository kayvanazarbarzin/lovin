-- 0070 — RAG diagnostics (T-408, PRD EVL-006): a golden-set case may name the knowledge documents
-- that should ground its answer (`know.document` ids of the suite's tenant). Diagnostics report a
-- retrieval miss when one the run's principal may see is not among the grounded top-k. Plain ids,
-- no foreign key: a deleted document must not make the case version unreadable or change it.
ALTER TABLE eval.test_case
  ADD COLUMN expected_sources uuid[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(expected_sources) <= 10);
