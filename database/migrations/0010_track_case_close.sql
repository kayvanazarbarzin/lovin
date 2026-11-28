-- 0010 — case lifecycle (E09.F1, T-120): the consent given at intake and, on close, the
-- recording reference and the resolution note (E2E-02 steps 3 and 6). Recording/consent rows
-- belong to other modules; the case only references them.
ALTER TABLE care.ticket
  ADD COLUMN consent_id   uuid REFERENCES cust.consent(id),
  ADD COLUMN recording_id uuid REFERENCES call.recording(id),
  ADD COLUMN resolution   text;
