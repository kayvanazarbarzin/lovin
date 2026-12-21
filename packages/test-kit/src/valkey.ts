// Valkey for integration tests (same image as the compose stack), with a random password.
import { randomBytes } from 'node:crypto';
import { GenericContainer, Wait } from 'testcontainers';
import { freePort, startOnFreePorts } from './docker.ts';

export const VALKEY_IMAGE =
  'valkey/valkey:8.1.12-alpine@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc';

export interface StartedValkey {
  host: string;
  port: number;
  password: string;
  stop(): Promise<void>;
}

export async function startValkey(): Promise<StartedValkey> {
  const password = randomBytes(24).toString('hex');
  const container = await startOnFreePorts(async () =>
    new GenericContainer(VALKEY_IMAGE)
      .withCommand(['valkey-server', '--requirepass', password])
      .withExposedPorts({ container: 6379, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  );
  return {
    host: container.getHost(),
    port: container.getMappedPort(6379),
    password,
    stop: async () => {
      await container.stop();
    },
  };
}
