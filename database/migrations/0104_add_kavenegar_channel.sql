-- T-531 (ADR-005 §Channel 2, owner 2026-12-16): SMS through Kavenegar as a channel provider. The
-- account's `credential_ref` holds `{"api_key", "line_number"}`; inbound SMS is polled, never pushed
-- (Kavenegar's forward-to-URL callback documents no signature). Kavenegar marks unread messages read
-- when it returns them, so for these accounts `poll_offset` is a marker: `fetching` while a fetched
-- batch may not be stored yet, NULL otherwise; a pass that finds `fetching` re-reads the read inbox.
ALTER TABLE chnl.account DROP CONSTRAINT account_provider_check;
ALTER TABLE chnl.account
  ADD CONSTRAINT account_provider_check
    CHECK (provider IN ('bale', 'rubika', 'telegram', 'email', 'webchat', 'plugin', 'kavenegar'));
