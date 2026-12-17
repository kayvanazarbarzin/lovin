-- 0112 — Voice bot calls (T-558, ADR-014 §5). The AI gateway opens a row when the bot takes a call
-- that the flag `feature.cti.voice_bot` and both monthly budgets allow (the bot minutes in
-- `cti.voice_bot`, the STT minutes in `ai.stt_minutes_per_month`), and closes it when the bot
-- reports the end. `seconds` is the call's length by the gateway's own clock, rounded up; the
-- tenant's bot minutes this Jalali month are the sum of it. No caller number or audio is stored.
CREATE TABLE aiml.voice_call (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz,
  seconds    int CHECK (seconds >= 0),
  CHECK ((ended_at IS NULL) = (seconds IS NULL))
);
CREATE INDEX voice_call_by_tenant ON aiml.voice_call (tenant_id, started_at);
