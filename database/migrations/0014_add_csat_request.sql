-- 0014 — CSAT after a case closes (E09.F4, T-123).
-- One survey per case (unique ticket_id), so a duplicate or repeated `case.closed.v1` sends nothing
-- new. `requested`: handed to the channel gateway, its id is the `client_msg_id`; `skipped`: not sent
-- (no granted service consent with an address for an allowed channel, or no sending account), kept
-- so the gap is visible. The customer's 1–5 reply is matched by (channel, address) and stored on
-- both the request and care.ticket.csat.
CREATE TABLE care.csat_request (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES orgs.tenant(id),
  ticket_id    uuid NOT NULL UNIQUE REFERENCES care.ticket(id),
  channel      text CHECK (channel IN ('email','bale')),
  address      text,
  consent_id   uuid REFERENCES cust.consent(id),
  status       text NOT NULL CHECK (status IN ('requested','skipped','answered')),
  skip_reason  text,
  score        smallint CHECK (score BETWEEN 1 AND 5),
  requested_at timestamptz NOT NULL DEFAULT now(),
  answered_at  timestamptz,
  CHECK (status = 'skipped' OR (channel IS NOT NULL AND address IS NOT NULL))
);
CREATE INDEX csat_request_open ON care.csat_request (tenant_id, channel, address, requested_at DESC)
  WHERE status = 'requested';
