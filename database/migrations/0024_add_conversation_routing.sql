-- T-206 (PRD §Inbox; ADR-005 §Channel 3): inbound routing state of a conversation. `opened_at` = start
-- of the current open period (NULL = never routed; set again on reopen); `version` counts routing and
-- inbox edits (event aggregate_version, If-Match for the inbox API).
ALTER TABLE chnl.conversation
  ADD COLUMN opened_at timestamptz,
  ADD COLUMN version int NOT NULL DEFAULT 1;
