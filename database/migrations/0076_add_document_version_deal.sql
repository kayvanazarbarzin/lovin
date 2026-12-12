-- 0076 — The deal a sales document version belongs to (T-538, ADR-006 §9). The quote approval
-- decision reads the customer groups of the deal's account when the version's process starts;
-- the deal link lives in Corteza and quotes are not projected, so each version keeps it. Versions
-- issued before this migration have none and are decided without groups.
ALTER TABLE sale.document_version ADD COLUMN deal_id uuid;
