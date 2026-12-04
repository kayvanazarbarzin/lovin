-- T-207 (ADR-005 §Channel 8): identity resolution. An exact match links `cust.identity` (existing
-- table) to the conversation; a weaker or ambiguous match is only a suggestion here, for an agent with
-- `channels.inbox.assign` on the conversation to confirm. Contacts are never merged by this.
CREATE TABLE cust.identity_suggestion (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  conversation_id uuid NOT NULL REFERENCES chnl.conversation(id),
  identity_type   text NOT NULL CHECK (identity_type IN ('phone','email','bale','rubika','telegram','webchat','pbx_caller')),
  identity_value  text NOT NULL,
  crm_contact_id  text NOT NULL,
  confidence      numeric(3,2) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  reason          text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','dismissed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  UNIQUE (conversation_id, crm_contact_id)
);
CREATE INDEX identity_suggestion_pending ON cust.identity_suggestion (conversation_id) WHERE status = 'pending';
