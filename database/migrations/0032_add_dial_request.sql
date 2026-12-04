-- T-216 click-to-call (ADR-005 §CTI 3): the API records a dial request; the cti-gateway (the only
-- process on the phone network) claims it and originates through the connection's control account
-- (`write=originate`). One row per (user, Idempotency-Key): a retried request dials once.
-- `outbound_context` is the PBX dialplan context that rings the agent and then the number.
ALTER TABLE call.pbx_connection ADD COLUMN outbound_context text NOT NULL DEFAULT 'from-internal'
  CHECK (outbound_context ~ '^[A-Za-z0-9_-]{1,64}$');

CREATE TABLE call.dial_request (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  requested_by    uuid NOT NULL REFERENCES orgs.user_profile(id),
  idempotency_key text NOT NULL,
  connection_id   uuid NOT NULL REFERENCES call.pbx_connection(id),
  extension       text NOT NULL,
  number          text NOT NULL CHECK (number ~ '^\+?[0-9*#]{2,32}$'),
  related_type    text,
  related_id      text,
  status          text NOT NULL DEFAULT 'requested'
                  CHECK (status IN ('requested','dialing','sent','failed','expired')),
  error           text,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  dialed_at       timestamptz,
  UNIQUE (tenant_id, requested_by, idempotency_key)
);
CREATE INDEX dial_request_pending ON call.dial_request (requested_at) WHERE status = 'requested';
