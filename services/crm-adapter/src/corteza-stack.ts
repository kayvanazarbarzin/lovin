// Test support (not exported): Corteza 2024.9.10 + its PostgreSQL in Testcontainers, a super-admin
// user and a JWT minted with the Corteza CLI. Used by the crm-adapter integration tests only.
import { randomBytes } from 'node:crypto';
import { freePort } from '@lavin/test-kit';
import { cortezaClient } from './corteza.ts';
import { provisionServiceAccount } from './provision.ts';
import { ensureCrmSchema } from './schema.ts';
import { clientCredentialsToken } from './token.ts';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';

const CORTEZA =
  'cortezaproject/corteza:2024.9.10@sha256:03624fb33b18b6375b33c27a04ee01e2a9ae363c7592e9c86669125722733bb0';
const POSTGRES =
  'pgvector/pgvector:0.8.7-pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f';

export interface CortezaStack {
  baseUrl: string;
  token: string;
  /** Corteza's own database, for counting records behind the API (test only). */
  database: StartedTestContainer;
  stop(): Promise<void>;
}

async function cli(corteza: StartedTestContainer, args: string[]) {
  const result = await corteza.exec(['./bin/corteza-server', ...args]);
  if (result.exitCode !== 0) throw new Error(`corteza-server ${args[0]} failed`);
  return result.output;
}

async function startServer(network: StartedNetwork, password: string) {
  return new GenericContainer(CORTEZA)
    .withNetwork(network)
    .withEnvironment({
      DB_DSN: `postgres://postgres:${password}@corteza-db:5432/corteza?sslmode=disable`,
      DOMAIN: 'localhost',
      HTTP_WEBAPP_ENABLED: 'false',
      ACTIONLOG_ENABLED: 'false',
      AUTH_JWT_SECRET: randomBytes(32).toString('hex'),
    })
    .withExposedPorts({ container: 80, host: await freePort() })
    .withWaitStrategy(Wait.forHttp('/healthcheck', 80).forStatusCode(200))
    .withStartupTimeout(240_000)
    .start();
}

/** A super-admin service user and a 12 h JWT minted by the Corteza CLI. */
async function mintToken(corteza: StartedTestContainer) {
  const email = 'lavin-service@lavin.test';
  await cli(corteza, [
    'users',
    'add',
    email,
    '--password',
    randomBytes(16).toString('hex') + 'Aa1!',
  ]);
  await cli(corteza, ['roles', 'useradd', 'super-admin', email]);
  const output = await cli(corteza, ['auth', 'jwt', email, '--duration', '12h']);
  const token = output.match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/)?.[0];
  if (!token) throw new Error('no JWT from corteza-server auth jwt');
  return token;
}

export async function startCorteza(): Promise<CortezaStack> {
  const network = await new Network().start();
  const password = randomBytes(16).toString('hex');
  const database = await new GenericContainer(POSTGRES)
    .withNetwork(network)
    .withNetworkAliases('corteza-db')
    .withEnvironment({ POSTGRES_PASSWORD: password, POSTGRES_DB: 'corteza' })
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const corteza = await startServer(network, password);
  const token = await mintToken(corteza);
  return {
    baseUrl: `http://${corteza.getHost()}:${corteza.getMappedPort(80)}`,
    token,
    database,
    async stop() {
      await corteza.stop();
      await database.stop();
      await network.stop();
    },
  };
}

/**
 * Admin client (super-admin JWT) plus the adapter's client on the least-privilege service account
 * (namespace `lavin_crm` and its modules created first, as `pnpm crm:setup` does).
 */
export async function serviceAccount(stack: CortezaStack) {
  const baseUrl = stack.baseUrl;
  const admin = cortezaClient({ baseUrl, token: () => stack.token });
  await ensureCrmSchema(admin);
  const { clientId, secret } = await provisionServiceAccount(admin, 'lavin_crm');
  const token = clientCredentialsToken({ baseUrl, clientId, secret: async () => secret });
  return { admin, client: cortezaClient({ baseUrl, token }) };
}
