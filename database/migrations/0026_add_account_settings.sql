-- T-208 (ADR-005 §Channel 2): non-secret driver settings per channel account. Webchat:
-- `allowed_origins` (exact scheme://host[:port] list the widget may run on) and an optional
-- `consent_text` shown before the first message. Secrets stay in conf.secret_ref.
ALTER TABLE chnl.account ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';
