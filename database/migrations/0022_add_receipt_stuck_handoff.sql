-- T-204 (ADR-005 §Channel 4, 6; AT-04, AT-13): `stuck` = a send that stayed `queued` past the
-- timeout (the provider may or may not have it; never re-sent automatically, only by a person);
-- `manual_handoff` = a channel post the bot is not verified for, to be published by hand.
ALTER TABLE chnl.delivery_receipt DROP CONSTRAINT delivery_receipt_status_check;
ALTER TABLE chnl.delivery_receipt ADD CONSTRAINT delivery_receipt_status_check
  CHECK (status IN ('queued','sent','delivered','read','failed','unsupported','suppressed',
                    'stuck','manual_handoff'));
CREATE INDEX delivery_receipt_message_at ON chnl.delivery_receipt (message_id, at DESC);
