-- T-205 (ADR-005 §Channel 2–3): `poll_offset` = the provider's cursor for accounts in polling mode
-- (Rubika getUpdates `next_offset_id`), saved after the batch is stored; `inbound_allowlist` = optional
-- source networks for webhook calls (Rubika has no documented signature). NULL = any source.
ALTER TABLE chnl.account
  ADD COLUMN poll_offset text,
  ADD COLUMN inbound_allowlist cidr[];
