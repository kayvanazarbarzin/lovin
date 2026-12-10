-- T-354: POP3 has no \Seen flag, so the channel remembers which messages of a mailbox it already
-- stored: one row per (account, UIDL), written in the same transaction as the message. Rows whose
-- UIDL is no longer on the server are removed after a clean poll (bookkeeping, not business data).
CREATE TABLE chnl.mail_uidl (
  account_id uuid NOT NULL REFERENCES chnl.account (id),
  uidl text NOT NULL CHECK (uidl ~ '^[\x21-\x7e]{1,70}$'),
  tenant_id uuid NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, uidl)
);
