-- 0013 — user notifications (E09.F3, T-122).
-- One row per (request event, recipient, channel): the unique key makes a duplicate
-- `notification.requested.v1` produce nothing new. The in-app row is the notification itself;
-- an email/Bale row's id is the `client_msg_id` of its `message.send.requested.v1`, so the
-- channel gateway sends it at most once and its delivery receipts live on chnl.message.
CREATE TABLE chnl.notification (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES orgs.tenant(id),
  request_event_id uuid NOT NULL,
  user_id          uuid NOT NULL REFERENCES orgs.user_profile(id),
  channel          text NOT NULL CHECK (channel IN ('in_app','email','bale')),
  template         text NOT NULL,
  params           jsonb NOT NULL DEFAULT '{}',
  -- `requested`: handed to the channel gateway; `skipped`: channel on but not usable (no
  -- address or no sending account), kept so the gap is visible.
  status           text NOT NULL CHECK (status IN ('delivered','requested','skipped')),
  skip_reason      text,
  read_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_event_id, user_id, channel)
);
CREATE INDEX notification_inbox ON chnl.notification (tenant_id, user_id, created_at DESC)
  WHERE channel = 'in_app';

-- Missing row = channel default (in_app and email on, bale off). `address` is the Bale chat id;
-- email goes to the profile's address.
CREATE TABLE chnl.notification_preference (
  tenant_id  uuid NOT NULL REFERENCES orgs.tenant(id),
  user_id    uuid NOT NULL REFERENCES orgs.user_profile(id),
  channel    text NOT NULL CHECK (channel IN ('in_app','email','bale')),
  enabled    boolean NOT NULL,
  address    text CHECK (address IS NULL OR length(address) BETWEEN 1 AND 64),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel)
);
