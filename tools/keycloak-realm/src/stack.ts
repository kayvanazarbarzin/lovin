// Test stack: Samba AD (test-ad image) + Keycloak (compose image, H2 dev DB) on one Docker network;
// the realm in infra/keycloak/realm is applied by keycloak-config-cli exactly as compose does.
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { freePort } from '@lavin/test-kit';
import { keycloakDirectory } from '../../../packages/http/src/index.ts';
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
  adminApiClientSecret: string;
  breakGlassPassword: string;
  adUserPassword: string;
  bindPassword: string;
}

export interface RealmStack {
  keycloakUrl: string;
  /** The Docker network Keycloak and the AD share, e.g. for a test mail server. */
  network: StartedNetwork;
  secrets: StackSecrets;
  samba: StartedTestContainer;
  /** Admin API as lavin-admin-api: the identity settings adapter (AD component, admin OTP flow). */
  directory: ReturnType<typeof keycloakDirectory>;
  /** Re-runs keycloak-config-cli (what every `stack:up` does); overrides replace realm variables. */
  applyRealm(overrides?: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
}

/** The Samba test AD as /admin/identity would describe it (T-345). */
export const TEST_AD = {
  url: 'ldaps://dc1.lavin.test:636',
  bindDn: `CN=svc-keycloak,${AD_BASE_DN}`,
  usersDn: AD_BASE_DN,
  groupsDn: AD_BASE_DN,
};

/** Random password that meets AD complexity and the realm password policy. */
export function secret(): string {
  return `${randomBytes(18).toString('base64url')}Aa1-`;
}

/**
 * Starts the stack and, unless `directory: false`, applies what the identity settings would: the
 * test AD as user federation and the browser flow without mandatory admin OTP.
 */
export async function startRealmStack(
  overrides: Record<string, string> = {},
  options: { directory?: boolean } = {},
): Promise<RealmStack> {
  const network = await new Network().start();
  const secrets = newSecrets();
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
  const keycloakUrl = `http://${keycloak.getHost()}:${keycloak.getMappedPort(8080)}`;
  const directory = keycloakDirectory({
    url: keycloakUrl,
    clientId: 'lavin-admin-api',
    clientSecret: secrets.adminApiClientSecret,
  });
  if (options.directory !== false) await applyTestDirectory(directory, secrets);
  return {
    keycloakUrl,
    network,
    secrets,
    samba,
    directory,
    applyRealm: apply,
    stop: async () => {
      await keycloak.stop();
      await samba.stop();
      await network.stop();
    },
  };
}

function newSecrets(): StackSecrets {
  return {
    adminPassword: secret(),
    tenantId: randomUUID(),
    webClientSecret: secret(),
    workerClientSecret: secret(),
    adminApiClientSecret: secret(),
    breakGlassPassword: secret(),
    adUserPassword: secret(),
    bindPassword: secret(),
  };
}

async function applyTestDirectory(
  directory: ReturnType<typeof keycloakDirectory>,
  secrets: StackSecrets,
) {
  await directory.bindBrowserFlow(false);
  const ad = { ...TEST_AD, enabled: true, bindPassword: secrets.bindPassword };
  await directory.applyDirectory({ ...ad, tenantId: secrets.tenantId });
}

/** On a busy CI runner the test Samba sometimes exits while it starts (Docker then reports it
 * unhealthy). Its output, with the test passwords hidden, goes to stderr, and one fresh container
 * is tried before the stack fails. */
async function startSamba(network: StartedNetwork, secrets: StackSecrets) {
  for (let attempt = 1; ; attempt += 1) {
    const output: string[] = [];
    const environment = {
      SAMBA_ADMIN_PASSWORD: secret(),
      LDAP_BIND_PASSWORD: secrets.bindPassword,
      TEST_USER_PASSWORD: secrets.adUserPassword,
    };
    try {
      return await sambaContainer(network, environment, output);
    } catch (error) {
      const hidden = Object.values(environment);
      const tail = hidden.reduce((text, value) => text.replaceAll(value, '***'), output.join(''));
      console.error(`samba-ad did not start (attempt ${attempt}): ${String(error)}\n${tail}`);
      if (attempt === 2) throw error;
    }
  }
}

async function sambaContainer(
  network: StartedNetwork,
  environment: Record<string, string>,
  output: string[],
) {
  const image = await GenericContainer.fromDockerfile(resolve(INFRA, 'compose/samba-ad')).build(
    'lavin-samba-ad:test',
    { deleteOnExit: false },
  );
  return image
    .withNetwork(network)
    .withNetworkAliases('dc1.lavin.test')
    .withHostname('dc1')
    .withEnvironment(environment)
    .withLogConsumer((stream) => stream.on('data', (line) => output.push(String(line))))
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
  const output: string[] = [];
  const container = new GenericContainer(CONFIG_CLI_IMAGE)
    .withNetwork(network)
    .withLogConsumer((stream) =>
      stream.on('data', (line: Buffer | string) => output.push(String(line))),
    )
    .withEnvironment({
      KEYCLOAK_URL: 'http://keycloak:8080',
      KEYCLOAK_USER: 'admin',
      KEYCLOAK_PASSWORD: adminPassword,
      KEYCLOAK_AVAILABILITYCHECK_ENABLED: 'true',
      IMPORT_FILES_LOCATIONS: '/config/*',
      IMPORT_VARSUBSTITUTION_ENABLED: 'true',
      // Same as compose: the AD component belongs to the identity settings (T-345).
      IMPORT_MANAGED_COMPONENT: 'no-delete',
      ...realmVariables,
    })
    .withCopyDirectoriesToContainer([
      { source: resolve(INFRA, 'keycloak/realm'), target: '/config' },
    ])
    .withWaitStrategy(Wait.forOneShotStartup())
    .withStartupTimeout(STARTUP_MS);
  // The one-shot container is gone when start() fails: keep its errors for the test report.
  const cli = await container.start().catch((error: unknown) => {
    const errors = output.filter((line) => /ERROR|Exception/.test(line)).slice(-5);
    throw new Error(`keycloak-config-cli failed: ${errors.join(' | ')}`, { cause: error });
  });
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
    KEYCLOAK_ADMIN_API_CLIENT_SECRET: secrets.adminApiClientSecret,
    KEYCLOAK_BREAKGLASS_PASSWORD: secrets.breakGlassPassword,
  };
}
