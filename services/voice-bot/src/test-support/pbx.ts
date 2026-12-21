// Test support: the Asterisk 20 test PBX (infra/compose/asterisk) whose extension 6000 sends the
// caller to the bot on this host over AudioSocket, SIPp phones in a second container of the same
// image, and the PoC hand-off through the CTI adapter's AMI `transfer` (control account, Redirect).
// Its extension 7000 goes over a SIP trunk to the voice edge (edge.ts, T-561).
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { asteriskAmiDriver } from '@lavin/cti-gateway';
import { freePort, startOnFreePorts } from '@lavin/test-kit';
import {
  GenericContainer,
  Network,
  TestContainers,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import type { HandoffRequest } from '../index.ts';
import { callerScenario, pcapOf, type CallerStep } from './rtp.ts';

const IMAGE = 'lavin-asterisk:test';
const AGENT_TRACE = '/tmp/agent-101.log';
/** A phone keeps sending RTP after the caller stops talking; Asterisk forwards only what arrives. */
const TRAILING_SILENCE = Buffer.alloc(8000 * 2 * 2);

/** An Asterisk a CTI connection reads (T-559): calls arrive in `inbound`; a hand-off is redirected
 * into `outbound`. */
export interface AmiPbx {
  pbx: StartedTestContainer;
  /** The AMI accounts' secrets. */
  secrets: { events: string; control: string };
  contexts: { inbound: string; outbound: string };
}

type AmiSecrets = ReturnType<typeof amiSecrets>;

export const amiSecrets = () => ({ events: randomBytes(18).toString('base64url'), control: randomBytes(18).toString('base64url') });

export interface BotPbx extends AmiPbx {
  network: StartedNetwork;
  sipp: StartedTestContainer;
  /** Sends the caller to agent 101 (AMI Redirect by the channel's unique id); the PoC only. */
  handoff(request: HandoffRequest): Promise<void>;
  stop(): Promise<void>;
}

function startPbx(network: StartedNetwork, secrets: AmiSecrets, botPort: number) {
  return startOnFreePorts(async () =>
    new GenericContainer(IMAGE)
      .withNetwork(network)
      .withNetworkAliases('pbx')
      .withEnvironment({
        AMI_EVENTS_SECRET: secrets.events,
        AMI_CONTROL_SECRET: secrets.control,
        VOICE_BOT_ADDRESS: `host.testcontainers.internal:${botPort}`,
      })
      .withExposedPorts({ container: 5038, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Asterisk Ready/))
      .start(),
  );
}

/** The PBX reaches the bot listening on `botPort` of this host. */
export async function startBotPbx(botPort: number): Promise<BotPbx> {
  await TestContainers.exposeHostPorts(botPort);
  const network = await new Network().start();
  const context = resolve(import.meta.dirname, '../../../../infra/compose/asterisk');
  await GenericContainer.fromDockerfile(context).build(IMAGE, { deleteOnExit: false });
  const secrets = amiSecrets();
  // root: SIPp's play_pcap_audio sends from a raw socket.
  const sipp = await new GenericContainer(IMAGE).withNetwork(network).withNetworkAliases('sipp').withUser('root').withCommand(['sipp']).start();
  const pbx = await startPbx(network, secrets, botPort);
  await sleep(3_000); // PJSIP finishes loading just after "Asterisk Ready".
  const control = { host: pbx.getHost(), port: pbx.getMappedPort(5038), username: 'lavin-control', secret: secrets.control };
  const driver = asteriskAmiDriver({ events: control, control });
  await sipp.exec(['sh', '-c', `nohup sipp -sf /sipp/ring.xml -p 5071 -m 100 -nostdin -timeout 1800s -trace_msg -message_file ${AGENT_TRACE} >/dev/null 2>&1 &`]);
  return {
    network,
    pbx,
    sipp,
    secrets,
    contexts: { inbound: 'from-trunk', outbound: 'from-internal' },
    async handoff(request) {
      if (!request.uniqueId) throw new Error('no channel id in the bot call UUID');
      await driver.transfer({ channel: request.uniqueId, extension: '101', context: 'from-internal' });
    },
    async stop() {
      await Promise.all([pbx.stop(), sipp.stop()]);
      await network.stop();
    },
  };
}

/** INVITEs agent 101's phone has received so far. */
export async function agentInvites(pbx: BotPbx): Promise<number> {
  const result = await pbx.sipp.exec(['sh', '-c', `grep -c '^INVITE ' ${AGENT_TRACE} || true`]);
  return Number(result.output.trim() || 0);
}

/** Starts one SIPp caller on `extension` (default 6000, the bot) in the background; `audio` files
 * become pcaps. With `dtx` the phone sends no RTP at all once a recording ends, as phones in silence
 * suppression do. */
export async function placeCall(
  pbx: BotPbx,
  call: { name: string; audio: Record<string, Buffer>; steps: CallerStep[]; dtx?: boolean; extension?: string },
) {
  const files = Object.entries(call.audio).map(([name, pcm]) => ({
    content: pcapOf(call.dtx ? pcm : Buffer.concat([pcm, TRAILING_SILENCE])),
    target: `/tmp/${call.name}-${name}.pcap`,
  }));
  const steps = call.steps.map((step) => ('play' in step ? { play: `/tmp/${call.name}-${step.play}.pcap` } : step));
  await pbx.sipp.copyContentToContainer([...files, { content: callerScenario(steps), target: `/tmp/${call.name}.xml` }]);
  const command = `sipp pbx:5060 -sf /tmp/${call.name}.xml -s ${call.extension ?? '6000'} -m 1 -nostdin -timeout 300s -trace_err -error_file /tmp/${call.name}.err`;
  await pbx.sipp.exec(['sh', '-c', `nohup ${command} >/dev/null 2>&1 &`]);
}

export async function waitFor<T>(read: () => Promise<T | undefined> | T | undefined, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out');
    await sleep(200);
  }
}
