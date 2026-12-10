-- 0073 — Failed deliveries per consumer and event (T-418). A consumer dead-letters an event after
-- `maxAttempts` real handler failures. JetStream's delivery count cannot tell those apart: it also
-- counts the redeliveries of a deferred event (an open channel circuit breaker, T-212), so a send
-- deferred through a long outage was dead-lettered on its first failure after recovery. The row
-- lives while an event keeps failing and is removed once it is handled or dead-lettered.
-- Delivery bookkeeping like evnt.inbox, so no tenant.
CREATE TABLE evnt.delivery_failure (
  consumer       text NOT NULL,
  event_id       uuid NOT NULL,
  failures       int NOT NULL CHECK (failures > 0),
  last_failed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON evnt.delivery_failure TO lavin_app;
