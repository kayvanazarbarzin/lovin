-- T-548 (ADR-012 §2 adapters): a channel account or a PBX connection may use an installed plugin as
-- its driver over the HTTP adapter contract (docs/api/plugin-adapter.yaml). `plugin_id` names the
-- plugin and is set exactly when the provider / driver is `plugin`. The gateways use such a row
-- only while the plugin is enabled for the row's tenant (`conf.plugin_tenant.enabled`) and its
-- manifest declares the adapter, so a plugin driver is off until an admin points a row at it.
ALTER TABLE chnl.account DROP CONSTRAINT account_provider_check;
ALTER TABLE chnl.account
  ADD CONSTRAINT account_provider_check
    CHECK (provider IN ('bale', 'rubika', 'telegram', 'email', 'webchat', 'plugin')),
  ADD COLUMN plugin_id text REFERENCES conf.plugin(id),
  ADD CONSTRAINT account_plugin_check CHECK ((provider = 'plugin') = (plugin_id IS NOT NULL));

ALTER TABLE call.pbx_connection DROP CONSTRAINT pbx_connection_driver_check;
ALTER TABLE call.pbx_connection
  ADD CONSTRAINT pbx_connection_driver_check
    CHECK (driver IN ('asterisk_ami', 'asterisk_ari', 'plugin')),
  ADD COLUMN plugin_id text REFERENCES conf.plugin(id),
  ADD CONSTRAINT pbx_connection_plugin_check CHECK ((driver = 'plugin') = (plugin_id IS NOT NULL));

CREATE INDEX account_plugin_idx ON chnl.account (plugin_id) WHERE plugin_id IS NOT NULL;
CREATE INDEX pbx_connection_plugin_idx ON call.pbx_connection (plugin_id)
  WHERE plugin_id IS NOT NULL;
