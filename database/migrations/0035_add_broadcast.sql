-- T-211 broadcast (E10.F9, PRD §policy: no bulk send without consent, unsubscribe and a cap).
-- A draft names its audience (CRM contact ids) and one channel account; a second user with
-- `channels.broadcast.approve` approves it (never the creator: CHECK below). Approval writes
-- `broadcast.approved.v1`; the fan-out consumer adds one recipient row per contact, in the same
-- transaction as each `message.send.requested.v1` (client_msg_id = recipient id), so a redelivered
-- or restarted fan-out sends nobody twice. A recipient without granted marketing consent, without
-- an address or over the tenant frequency cap is `suppressed` with its reason and gets no message.
CREATE TABLE chnl.broadcast (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  account_id       uuid NOT NULL REFERENCES chnl.account(id),
  business_unit_id uuid REFERENCES orgs.business_unit(id),
  subject          text,
  body             text NOT NULL,
  contact_ids      text[] NOT NULL CHECK (cardinality(contact_ids) BETWEEN 1 AND 1000),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  created_by       uuid NOT NULL REFERENCES orgs.user_profile(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  approved_by      uuid REFERENCES orgs.user_profile(id),
  approved_at      timestamptz,
  version          int NOT NULL DEFAULT 1,
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK ((status = 'approved') = (approved_by IS NOT NULL))
);

CREATE TABLE chnl.broadcast_recipient (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  broadcast_id   uuid NOT NULL REFERENCES chnl.broadcast(id),
  crm_contact_id text NOT NULL,
  address        text,
  status         text NOT NULL CHECK (status IN ('requested','suppressed')),
  reason         text CHECK (reason IN ('no_consent','opted_out','no_address','frequency_cap')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (broadcast_id, crm_contact_id),
  CHECK ((status = 'suppressed') = (reason IS NOT NULL))
);
-- Frequency cap: messages a contact was sent within the tenant's period.
CREATE INDEX broadcast_recipient_sent ON chnl.broadcast_recipient (tenant_id, crm_contact_id, created_at)
  WHERE status = 'requested';
