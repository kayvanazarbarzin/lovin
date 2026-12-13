// One Keycloak service client per enabled plugin and tenant (T-545, ADR-012 §2 "API in"). The client
// authenticates with a JWT signed by the plugin's own key (client-jwt, ES256; Keycloak holds only
// the public JWK), and carries its own mappers: `principal_type: plugin`, the tenant's `tenant_id`
// and audience lavin-api. The API takes a plugin token as a service principal, so packages/authz
// matches its `service` role binding by client id (azp); every other service accepts only
// `principal_type: service`, so a plugin token opens nothing but the API's permission checks.
import type { AdminRequest } from './keycloak-identity.ts';

export interface PluginClient {
  clientId: string;
  name: string;
  tenantId: string;
  /** Public EC JWK (`kid`, `alg` ES256) the plugin signs its client assertions with. */
  jwk: object;
}

function hardcoded(name: string, value: string) {
  return {
    name,
    protocol: 'openid-connect',
    protocolMapper: 'oidc-hardcoded-claim-mapper',
    config: {
      'claim.name': name,
      'claim.value': value,
      'jsonType.label': 'String',
      'access.token.claim': 'true',
      'id.token.claim': 'false',
      'userinfo.token.claim': 'false',
      'introspection.token.claim': 'true',
    },
  };
}

const audience = {
  name: 'audience lavin-api',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-audience-mapper',
  config: {
    'included.client.audience': 'lavin-api',
    'access.token.claim': 'true',
    'id.token.claim': 'false',
    'introspection.token.claim': 'true',
  },
};

function representation(client: PluginClient) {
  return {
    clientId: client.clientId,
    name: client.name,
    enabled: true,
    protocol: 'openid-connect',
    publicClient: false,
    clientAuthenticatorType: 'client-jwt',
    standardFlowEnabled: false,
    implicitFlowEnabled: false,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: true,
    attributes: {
      'use.jwks.url': 'false',
      'use.jwks.string': 'true',
      'jwks.string': JSON.stringify({ keys: [client.jwk] }),
      'token.endpoint.auth.signing.alg': 'ES256',
    },
    defaultClientScopes: ['basic'],
    optionalClientScopes: [],
    protocolMappers: [
      hardcoded('principal_type', 'plugin'),
      hardcoded('tenant_id', client.tenantId),
      audience,
    ],
  };
}

async function must(response: Response, ok: number[]) {
  if (!ok.includes(response.status))
    throw new Error(`Keycloak client request failed (HTTP ${response.status})`);
  return response;
}

export function clientOperations(request: AdminRequest) {
  async function internalId(clientId: string) {
    const path = '/clients?clientId=' + encodeURIComponent(clientId);
    const response = await must(await request(path), [200]);
    const found = (await response.json()) as { id: string; clientId: string }[];
    return found.find((client) => client.clientId === clientId)?.id ?? null;
  }
  return {
    /**
     * Creates the plugin's client, or updates the one there in place (same service account, so a
     * failed update never leaves an enabled plugin without a client). Keycloak keeps mappers out of
     * a client update: they are set at creation, so a mapper change needs disable, then enable.
     */
    async savePluginClient(client: PluginClient) {
      const existing = await internalId(client.clientId);
      const { protocolMappers: _mappers, ...settings } = representation(client);
      if (existing)
        await must(await request('/clients/' + existing, { method: 'PUT', body: settings }), [204]);
      else
        await must(
          await request('/clients', { method: 'POST', body: representation(client) }),
          [201],
        );
    },
    /** Removes the client: tokens it holds stop refreshing; the binding is already gone. */
    async removePluginClient(clientId: string) {
      const existing = await internalId(clientId);
      if (!existing) return;
      await must(await request('/clients/' + existing, { method: 'DELETE' }), [204, 404]);
    },
  };
}
