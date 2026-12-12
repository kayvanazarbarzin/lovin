-- 0094 — Speech-to-text usage (T-517, ADR-010). A transcription through the AI gateway writes its
-- trace row with the audio length; the tenant's monthly budget (`ai.stt_minutes_per_month`) is
-- counted from these rows. The row is written before the job runs (a reservation, under a
-- per-tenant advisory lock) and removed again when the job fails.
ALTER TABLE aiml.response_trace ADD COLUMN audio_ms int CHECK (audio_ms >= 0);

CREATE INDEX response_trace_audio_by_tenant ON aiml.response_trace (tenant_id, created_at)
  WHERE audio_ms IS NOT NULL;
