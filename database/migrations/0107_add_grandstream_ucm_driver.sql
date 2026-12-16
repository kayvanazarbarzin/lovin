-- T-530: a PBX connection may drive a Grandstream UCM through the UCM's own HTTPS and WebSocket API
-- (driver `grandstream_ucm`), with the same host, port, TLS flag and events / control accounts as
-- an AMI connection. Only a new allowed value: existing rows are unchanged.
ALTER TABLE call.pbx_connection DROP CONSTRAINT pbx_connection_driver_check;
ALTER TABLE call.pbx_connection
  ADD CONSTRAINT pbx_connection_driver_check
    CHECK (driver IN ('asterisk_ami', 'asterisk_ari', 'grandstream_ucm', 'plugin'));
