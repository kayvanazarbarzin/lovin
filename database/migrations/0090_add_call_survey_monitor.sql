-- 0090 — post-call survey and supervisor monitor (T-521, PRD CTI-007, ADR-005 §CTI 2–3).
-- The survey IVR's DTMF answer (1–5) is stored once on the call (`csat`, first answer wins) and
-- copied once to the call's case (care.ticket.csat) by the API. A monitor request is a supervisor
-- asking to listen to, whisper to or barge into an agent's live call from their own extension; the
-- cti-gateway claims it once (like a dial request) and starts ChanSpy through the control account.
-- Behind `feature.cti.monitor`; each request is audited and, per tenant policy, the agent notified.
ALTER TABLE call.call
  ADD COLUMN csat    smallint CHECK (csat BETWEEN 1 AND 5),
  ADD COLUMN csat_at timestamptz;

CREATE TABLE call.monitor_request (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES orgs.tenant(id),
  call_id              uuid NOT NULL REFERENCES call.call(id),
  connection_id        uuid NOT NULL REFERENCES call.pbx_connection(id),
  supervisor_id        uuid NOT NULL REFERENCES orgs.user_profile(id),
  supervisor_extension text NOT NULL,
  agent_extension      text NOT NULL,
  mode                 text NOT NULL CHECK (mode IN ('listen', 'whisper', 'barge')),
  status               text NOT NULL DEFAULT 'requested'
                       CHECK (status IN ('requested', 'starting', 'sent', 'failed', 'expired')),
  error                text,
  requested_at         timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz
);
CREATE INDEX monitor_request_pending ON call.monitor_request (requested_at)
  WHERE status = 'requested';
CREATE INDEX monitor_request_call ON call.monitor_request (call_id);
