// Test support for queue and dial tests on the test PBX (not exported): Asterisk 20 with the T-520
// queue and SIPp phones in a second container of the same image, on one Docker network.
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { freePort, startOnFreePorts } from '@lavin/test-kit';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';

const IMAGE = 'lavin-asterisk:test';

export interface TestPbx {
  network: StartedNetwork;
  pbx: StartedTestContainer;
  sipp: StartedTestContainer;
  secrets: { events: string; control: string };
  stop(): Promise<void>;
}

export async function startTestPbx(): Promise<TestPbx> {
  const network = await new Network().start();
  const context = resolve(import.meta.dirname, '../../../../infra/compose/asterisk');
  await GenericContainer.fromDockerfile(context).build(IMAGE, { deleteOnExit: false });
  const secrets = {
    events: randomBytes(18).toString('base64url'),
    control: randomBytes(18).toString('base64url'),
  };
  const sipp = await new GenericContainer(IMAGE)
    .withNetwork(network)
    .withNetworkAliases('sipp')
    .withCommand(['sipp'])
    .start();
  const pbx = await startOnFreePorts(async () =>
    new GenericContainer(IMAGE)
      .withNetwork(network)
      .withNetworkAliases('pbx')
      .withEnvironment({ AMI_EVENTS_SECRET: secrets.events, AMI_CONTROL_SECRET: secrets.control })
      .withExposedPorts({ container: 5038, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Asterisk Ready/))
      .start(),
  );
  await sleep(3_000); // PJSIP finishes loading just after "Asterisk Ready".
  return {
    network,
    pbx,
    sipp,
    secrets,
    async stop() {
      await Promise.all([pbx.stop(), sipp.stop()]);
      await network.stop();
    },
  };
}

const trace = (extension: string) => `/tmp/agent-${extension}.log`;

/** A phone on `extension` (port 5070 + last digit) that rings and never answers. */
export async function ringingPhone(pbx: TestPbx, extension: string) {
  const port = 5070 + Number(extension.slice(-1));
  await pbx.sipp.exec([
    'sh',
    '-c',
    `nohup sipp -sf /sipp/ring.xml -p ${port} -m 50 -nostdin -timeout 300s -trace_msg -message_file ${trace(extension)} >/dev/null 2>&1 &`,
  ]);
}

/** A phone on `extension` that answers every call (SIPp's built-in UAS). */
export async function answeringPhone(pbx: TestPbx, extension: string) {
  const port = 5070 + Number(extension.slice(-1));
  await pbx.sipp.exec([
    'sh',
    '-c',
    `nohup sipp -sn uas -p ${port} -m 50 -nostdin -timeout 300s >/dev/null 2>&1 &`,
  ]);
}

/** A caller who talks to the agent on 5000 and answers the survey with 4 after `waitMs`. */
export async function surveyedCall(pbx: TestPbx, waitMs: number) {
  const command = `sipp pbx:5060 -sf /sipp/survey.xml -s 5000 -m 1 -d ${waitMs} -nostdin -timeout 60s`;
  const result = await pbx.sipp.exec(['sh', '-c', `${command} >/dev/null 2>&1`]);
  return result.exitCode;
}

/** INVITEs the phone on `extension` has received so far. */
export async function invites(pbx: TestPbx, extension: string) {
  const result = await pbx.sipp.exec([
    'sh',
    '-c',
    `grep -c '^INVITE ' ${trace(extension)} || true`,
  ]);
  return Number(result.output.trim() || 0);
}

/** A caller who rings `service` and gives up (CANCEL) after `waitMs`. */
export async function abandonedCall(pbx: TestPbx, service: string, waitMs: number) {
  const command = `sipp pbx:5060 -sf /sipp/abandon.xml -s ${service} -m 1 -d ${waitMs} -nostdin -timeout 60s`;
  const result = await pbx.sipp.exec(['sh', '-c', `${command} >/dev/null 2>&1`]);
  return result.exitCode;
}
