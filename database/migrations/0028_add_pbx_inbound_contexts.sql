-- T-213: dialplan contexts that receive calls from outside (trunks) per PBX connection; calls that
-- start in one of them are `inbound`, others `internal`. Set by the admin with the connection.
ALTER TABLE call.pbx_connection
  ADD COLUMN inbound_contexts text[] NOT NULL DEFAULT '{}';
