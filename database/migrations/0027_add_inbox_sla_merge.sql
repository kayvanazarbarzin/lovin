-- T-209 (PRD §Inbox, E10.F7): unified inbox state. `sla_breached_at` marks the first-response SLA as
-- breached once per pending response (cleared by the agent's reply), so `inbox.sla.breached.v1` is
-- written once. `merged_into_id`: a conversation of the same contact folded into another; its
-- messages stay where they are and are shown in the target's thread (nothing is moved or deleted).
ALTER TABLE chnl.conversation
  ADD COLUMN sla_breached_at timestamptz,
  ADD COLUMN merged_into_id uuid REFERENCES chnl.conversation(id),
  ADD CONSTRAINT conversation_not_merged_into_self CHECK (merged_into_id <> id);
CREATE INDEX conversation_sla_pending ON chnl.conversation (sla_due_at)
  WHERE sla_due_at IS NOT NULL AND sla_breached_at IS NULL;
CREATE INDEX conversation_merged_into ON chnl.conversation (merged_into_id)
  WHERE merged_into_id IS NOT NULL;
CREATE INDEX conversation_inbox_order ON chnl.conversation (tenant_id, last_message_at DESC, id);
CREATE INDEX message_thread ON chnl.message (conversation_id, created_at, id);
