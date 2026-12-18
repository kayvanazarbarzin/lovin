-- 0113 — Voice bot hand-off requests (T-559, ADR-014 §4). The bot asks the API to pass a call to a
-- person; the API records one request per call (a second one is refused) with the reason and the
-- call's turn texts, numbers and e-mail addresses already masked (T-522), and the target from the
-- tenant's `cti.voice_bot` (`handoff_extension`, in the connection's outbound context). cti-gateway
-- claims it like a monitor request and redirects the caller's channel; a request nobody picked up
-- within 20 s expires. The agent who answers sees the reason and the turns on the call. The turns are
-- cleared at `retain_until`, set from `cti.recording_retention_days` (owner 2026-12-18), as the
-- call's transcript goes with its recording.
CREATE TABLE call.handoff_request (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES orgs.tenant(id),
  call_id       uuid NOT NULL UNIQUE REFERENCES call.call(id),
  connection_id uuid NOT NULL REFERENCES call.pbx_connection(id),
  channel       text NOT NULL,
  extension     text NOT NULL,
  reason        text NOT NULL CHECK (reason IN ('answer', 'case_status', 'create_case', 'callback',
                  'handoff', 'dtmf', 'unclear', 'turns', 'time', 'error', 'refused')),
  turns         jsonb NOT NULL DEFAULT '[]',
  status        text NOT NULL DEFAULT 'requested'
                CHECK (status IN ('requested', 'starting', 'sent', 'failed', 'expired')),
  error         text,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  retain_until  timestamptz NOT NULL
);
CREATE INDEX handoff_request_pending ON call.handoff_request (requested_at)
  WHERE status = 'requested';
CREATE INDEX handoff_request_retention ON call.handoff_request (retain_until)
  WHERE turns <> '[]'::jsonb;
-- The API finds the bot's call by the caller channel's id, which is the call's linkedid.
CREATE INDEX call_live_by_linkedid ON call.call (linkedid) WHERE ended_at IS NULL;
