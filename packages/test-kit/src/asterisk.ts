// The Asterisk 20 test PBX (infra/compose/asterisk) with random AMI secrets: the read-only events
// account `lavin-events` and the originate-only control account `lavin-control`. Used by the PBX
// admin tests (T-219); AMI on a random host port without TLS.
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { GenericContainer, Wait } from 'testcontainers';
import { freePort, startOnFreePorts } from './docker.ts';
import { MIGRATIONS_DIR } from './postgres.ts';

export const ASTERISK_TEST_IMAGE = 'lavin-asterisk:test';

export interface StartedTestPbx {
  host: string;
  port: number;
  events: { username: string; secret: string };
  control: { username: string; secret: string };
  stop(): Promise<void>;
}

export async function startTestPbx(): Promise<StartedTestPbx> {
  const context = resolve(MIGRATIONS_DIR, '../../infra/compose/asterisk');
  await GenericContainer.fromDockerfile(context).build(ASTERISK_TEST_IMAGE, { deleteOnExit: false });
  const events = { username: 'lavin-events', secret: randomBytes(18).toString('base64url') };
  const control = { username: 'lavin-control', secret: randomBytes(18).toString('base64url') };
  const container = await startOnFreePorts(async () =>
    new GenericContainer(ASTERISK_TEST_IMAGE)
      .withEnvironment({ AMI_EVENTS_SECRET: events.secret, AMI_CONTROL_SECRET: control.secret })
      .withExposedPorts({ container: 5038, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Asterisk Ready/))
      .start(),
  );
  return {
    host: container.getHost(),
    port: container.getMappedPort(5038),
    events,
    control,
    stop: async () => {
      await container.stop();
    },
  };
}
