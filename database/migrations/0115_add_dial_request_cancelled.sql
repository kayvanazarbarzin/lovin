-- T-591: the person who booked a scheduled call can cancel it while it is still `requested`. The
-- cti-gateway claims and expires only `requested` rows, so a cancelled call is never dialled.
ALTER TABLE call.dial_request DROP CONSTRAINT dial_request_status_check;
ALTER TABLE call.dial_request ADD CONSTRAINT dial_request_status_check
  CHECK (status IN ('requested','dialing','sent','failed','expired','cancelled'));
