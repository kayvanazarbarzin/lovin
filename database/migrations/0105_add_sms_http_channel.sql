-- T-531 (owner 2026-12-16: the SMS panel must be definable by the system admin): provider `sms_http`,
-- an SMS panel the admin defines as HTTP templates. The account's `credential_ref` holds the whole
-- definition (send, health and inbound requests plus the panel's secrets, `smsHttpSchema` in
-- @lavin/settings). Inbound is by the panel's webhook (`mode = 'webhook'`, the random alias is the
-- secret) or by polling (`mode = 'polling'`, `poll_offset` = the largest numeric message id stored).
ALTER TABLE chnl.account DROP CONSTRAINT account_provider_check;
ALTER TABLE chnl.account
  ADD CONSTRAINT account_provider_check
    CHECK (provider IN ('bale', 'rubika', 'telegram', 'email', 'webchat', 'plugin', 'kavenegar',
                        'sms_http'));
