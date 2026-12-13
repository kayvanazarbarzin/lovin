-- T-545 (ADR-012 §3–§6): plugins run as their own containers, outside Lavin's processes.
-- `conf.plugin` is the install-wide registry `pnpm plugin:install` writes after it has checked the
-- bundle: the signed manifest, the image digest, which trusted publisher key verified it (sha256
-- fingerprint), the SPDX license and the public key the plugin signs its Keycloak client assertions
-- with (private_key_jwt: Lavin never holds a plugin credential). Like `conf.definition` it has no
-- tenant: one install serves the deployment. `conf.plugin_tenant` is one tenant's switch: enabled
-- after a second admin approved the permissions (`auth.change_request` kind `plugin.enable`),
-- holding the approved permission keys, the binding scope, the Keycloak client id and the
-- tenant role the binding uses. Disabling keeps the row with `enabled = false`.
CREATE TABLE conf.plugin (
  id            text PRIMARY KEY CHECK (char_length(id) <= 100
                  AND id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*){1,3}$'),
  version       text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 64),
  publisher     text NOT NULL CHECK (char_length(publisher) BETWEEN 1 AND 100),
  publisher_key text NOT NULL CHECK (publisher_key ~ '^sha256:[0-9a-f]{64}$'),
  image_digest  text NOT NULL CHECK (image_digest ~ '^sha256:[0-9a-f]{64}$'),
  license       text NOT NULL CHECK (char_length(license) BETWEEN 1 AND 200),
  manifest      jsonb NOT NULL,
  client_jwk    jsonb NOT NULL,
  installed_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE conf.plugin_tenant (
  id             uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), -- outbox aggregate id
  tenant_id      uuid NOT NULL REFERENCES orgs.tenant(id),
  plugin_id      text NOT NULL REFERENCES conf.plugin(id),
  enabled        boolean NOT NULL,
  plugin_version text NOT NULL,
  permissions    text[] NOT NULL,
  scope_type     auth.scope_type NOT NULL CHECK (scope_type IN ('tenant', 'business_unit', 'team')),
  scope_id       uuid,
  client_id      text NOT NULL,
  role_id        uuid REFERENCES auth.role(id),
  requested_by   uuid NOT NULL,
  approved_by    uuid NOT NULL CHECK (approved_by <> requested_by),
  changed_by     uuid NOT NULL,
  changed_at     timestamptz NOT NULL DEFAULT now(),
  version        int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, plugin_id),
  CHECK ((scope_type IN ('business_unit', 'team')) = (scope_id IS NOT NULL)),
  CHECK (enabled = (role_id IS NOT NULL))
);
