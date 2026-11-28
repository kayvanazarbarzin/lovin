-- 0012 — email channel (SALE-012, T-112).
-- cust.consent.address: the normalized address a channel consent is about (email lower-case, phone
-- E.164). Marketing mail goes out only when the newest marketing/email consent for the recipient
-- address is granted; the signed unsubscribe link records granted = false.
ALTER TABLE cust.consent ADD COLUMN address text;
CREATE INDEX consent_by_address ON cust.consent (tenant_id, purpose, channel, address, recorded_at DESC)
  WHERE address IS NOT NULL;

-- Email subject (other channels leave it null).
ALTER TABLE chnl.message ADD COLUMN subject text;

-- `suppressed`: not sent because the recipient has no consent for the message purpose.
ALTER TABLE chnl.delivery_receipt DROP CONSTRAINT delivery_receipt_status_check;
ALTER TABLE chnl.delivery_receipt ADD CONSTRAINT delivery_receipt_status_check
  CHECK (status IN ('queued','sent','delivered','read','failed','unsupported','suppressed'));
