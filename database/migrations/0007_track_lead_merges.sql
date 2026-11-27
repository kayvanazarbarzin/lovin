-- 0007 — lead merges with rollback (SALE-002, T-106; ADR-006 amendment). Corteza keeps no merge
-- history, so the crm module records each merge here: the kept record's fields before the merge,
-- the merged (soft-deleted) records and the task links that moved. Written by the API crm module.
CREATE TABLE sale.lead_merge (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  kept_record_id   text NOT NULL,                  -- Corteza id of the lead that stays
  merged_record_ids text[] NOT NULL CHECK (cardinality(merged_record_ids) BETWEEN 1 AND 10),
  snapshot         jsonb NOT NULL,                 -- kept lead's business fields before the merge
  moved_links      jsonb NOT NULL DEFAULT '[]',    -- [{taskId, relatedId}] for the rollback
  status           text NOT NULL CHECK (status IN ('pending','merged','rolled_back')),
  merged_by        uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  rolled_back_by   uuid,
  rolled_back_at   timestamptz,
  version          integer NOT NULL DEFAULT 1
);
CREATE INDEX lead_merge_kept ON sale.lead_merge (tenant_id, kept_record_id);
