-- T-546 (ADR-012 §2 events out): one row per event a plugin is to receive. The worker's intake
-- consumer adds a row once per (tenant, plugin, event) after checking that the plugin is enabled,
-- subscribed, and allowed to see the record; the delivery job posts it to the plugin's proxy with
-- retries and backoff. The row is the delivery log: attempts, the last HTTP status or error, and
-- the outcome. `dead` = gave up after the last attempt (dead letter); `dropped` = the plugin was
-- disabled or unsubscribed before delivery. `body` holds only the catalogue's fields (ids, no PII).
CREATE TABLE evnt.plugin_delivery (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES orgs.tenant(id),
  plugin_id       text NOT NULL REFERENCES conf.plugin(id),
  event_id        uuid NOT NULL,
  event_type      text NOT NULL CHECK (event_type ~ '^[a-z_]+(\.[a-z_]+)*\.v[0-9]+$'),
  body            jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'delivered', 'dead', 'dropped')),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status     integer,
  last_error      text CHECK (char_length(last_error) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  UNIQUE (tenant_id, plugin_id, event_id),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);

CREATE INDEX plugin_delivery_due ON evnt.plugin_delivery (next_attempt_at)
  WHERE status = 'pending';
