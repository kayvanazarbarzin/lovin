// Test stack: Samba AD (test-ad image) + Keycloak (compose image, H2 dev DB) on one Docker network;
// the realm in infra/keycloak/realm is applied by keycloak-config-cli exactly as compose does.
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { freePort } from '@lavin/test-kit';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';

// Same digests as infra/compose/docker-compose.yml.
const KEYCLOAK_IMAGE =
  'quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3';
const CONFIG_CLI_IMAGE =
  'adorsys/keycloak-config-cli:6.5.1-26.5.5@sha256:0955d98c8a341898b7aa177477edf8a1e90569ae50bbe7598141c1270b773274';
const INFRA = resolve(import.meta.dirname, '../../../infra');
const AD_BASE_DN = 'CN=Users,DC=lavin,DC=test';
const STARTUP_MS = 240_000;

export interface StackSecrets {
  adminPassword: string;
  tenantId: string;
  webClientSecret: string;
  workerClientSecret: string;
  breakGlassPassword: string;
  adUserPassword: string;
  bindPassword: string;
}

export interface RealmStack {
  keycloakUrl: string;
  secrets: StackSecrets;
  samba: StartedTestContainer;
  /** Re-runs keycloak-config-cli; overrides replace realm variables (e.g. the admin OTP switch). */
  applyRealm(overrides?: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
}

/** Random password that meets AD complexity and the realm password policy. */
export function secret(): string {
  return `${randomBytes(18).toString('base64url')}Aa1-`;
}

export async function startRealmStack(overrides: Record<string, string> = {}): Promise<RealmStack> {
  const network = await new Network().start();
  const secrets: StackSecrets = {
    adminPassword: secret(),
    tenantId: randomUUID(),
    webClientSecret: secret(),
    workerClientSecret: secret(),
    breakGlassPassword: secret(),
    adUserPassword: secret(),
    bindPassword: secret(),
  };
  const samba = await startSamba(network, secrets);
  const caPem = (await samba.exec(['cat', '/var/lib/samba/private/tls/ca.pem'])).output;
  const keycloak = await startKeycloak(network, caPem, secrets.adminPassword);
  const apply = (changes: Record<string, string> = {}) =>
    applyRealm(network, secrets.adminPassword, {
      ...realmEnvironment(secrets),
      ...overrides,
      ...changes,
    });
  await apply();
  return {
    keycloakUrl: `http://${keycloak.getHost()}:${keycloak.getMappedPort(8080)}`,
    secrets,
    samba,
    applyRealm: apply,
    stop: async () => {
      await keycloak.stop();
      await samba.stop();
      await network.stop();
    },
  };
}

async function startSamba(network: StartedNetwork, secrets: StackSecrets) {
  const image = await GenericContainer.fromDockerfile(resolve(INFRA, 'compose/samba-ad')).build(
    'lavin-samba-ad:test',
    { deleteOnExit: false },
  );
  return image
    .withNetwork(network)
    .withNetworkAliases('dc1.lavin.test')
    .withHostname('dc1')
    .withEnvironment({
      SAMBA_ADMIN_PASSWORD: secret(),
      LDAP_BIND_PASSWORD: secrets.bindPassword,
      TEST_USER_PASSWORD: secrets.adUserPassword,
    })
    .withWaitStrategy(Wait.forHealthCheck())
    .withStartupTimeout(STARTUP_MS)
    .start();
}

async function startKeycloak(network: StartedNetwork, caPem: string, adminPassword: string) {
  return (
    new GenericContainer(KEYCLOAK_IMAGE)
      .withNetwork(network)
      .withNetworkAliases('keycloak')
      // Lets back-channel logout reach a test server on the host (Docker Desktop and Linux).
      .withExtraHosts([{ host: 'host.docker.internal', ipAddress: 'host-gateway' }])
      .withCommand(['start-dev'])
      .withEnvironment({
        KC_BOOTSTRAP_ADMIN_USERNAME: 'admin',
        KC_BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
      })
      .withCopyDirectoriesToContainer([
        { source: resolve(INFRA, 'keycloak/themes/lavin'), target: '/opt/keycloak/themes/lavin' },
      ])
      .withCopyContentToContainer([
        { content: caPem, target: '/opt/keycloak/conf/truststores/samba-ad-ca.pem' },
      ])
      .withExposedPorts({ container: 8080, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/started in/))
      .withStartupTimeout(STARTUP_MS)
      .start()
  );
}

async function applyRealm(
  network: StartedNetwork,
  adminPassword: string,
  realmVariables: Record<string, string>,
): Promise<void> {
  const cli = await new GenericContainer(CONFIG_CLI_IMAGE)
    .withNetwork(network)
    .withEnvironment({
      KEYCLOAK_URL: 'http://keycloak:8080',
      KEYCLOAK_USER: 'admin',
      KEYCLOAK_PASSWORD: adminPassword,
      KEYCLOAK_AVAILABILITYCHECK_ENABLED: 'true',
      IMPORT_FILES_LOCATIONS: '/config/*',
      IMPORT_VARSUBSTITUTION_ENABLED: 'true',
      ...realmVariables,
    })
    .withCopyDirectoriesToContainer([
      { source: resolve(INFRA, 'keycloak/realm'), target: '/config' },
    ])
    .withWaitStrategy(Wait.forOneShotStartup())
    .withStartupTimeout(STARTUP_MS)
    .start();
  await cli.stop();
}

/** The variables infra/keycloak/realm/lavin.yaml reads (same names as env.example). */
function realmEnvironment(secrets: StackSecrets): Record<string, string> {
  return {
    LAVIN_TENANT_ID: secrets.tenantId,
    LAVIN_WEB_URL: 'http://localhost:3000',
    KEYCLOAK_WEB_BACKCHANNEL_URL: 'http://localhost:3000/auth/backchannel-logout',
    KEYCLOAK_WEB_CLIENT_SECRET: secrets.webClientSecret,
    KEYCLOAK_WORKER_CLIENT_SECRET: secrets.workerClientSecret,
    KEYCLOAK_CHANNEL_GATEWAY_CLIENT_SECRET: secret(),
    KEYCLOAK_CTI_GATEWAY_CLIENT_SECRET: secret(),
    KEYCLOAK_EVAL_SERVICE_CLIENT_SECRET: secret(),
    KEYCLOAK_API_SERVICE_CLIENT_SECRET: secret(),
    KEYCLOAK_BREAKGLASS_PASSWORD: secrets.breakGlassPassword,
    KEYCLOAK_ADMIN_OTP_REQUIREMENT: 'DISABLED',
    KEYCLOAK_LDAP_ENABLED: 'true',
    KEYCLOAK_LDAP_URL: 'ldaps://dc1.lavin.test:636',
    KEYCLOAK_LDAP_BIND_DN: `CN=svc-keycloak,${AD_BASE_DN}`,
    KEYCLOAK_LDAP_BIND_PASSWORD: secrets.bindPassword,
    KEYCLOAK_LDAP_USERS_DN: AD_BASE_DN,
    KEYCLOAK_LDAP_GROUPS_DN: AD_BASE_DN,
  };
}
