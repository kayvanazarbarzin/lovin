-- T-214 (owner decision 2026-12-04, option b): AMI never replays Cdr/CEL, so a call that ended while
-- the gateway was disconnected is closed by the resync at the reconnect time. Such an end time is
-- an upper bound, not the real hangup time: `end_estimated` marks it for reports and consumers.
ALTER TABLE call.call ADD COLUMN end_estimated boolean NOT NULL DEFAULT false;
