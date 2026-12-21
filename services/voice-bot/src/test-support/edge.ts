// Test support (T-561): the voice edge (infra/compose/voice-edge, Asterisk 20.15) on the test PBX's
// network. The test PBX plays a PBX without AudioSocket (the UCM): its extension 7000 goes over a SIP
// trunk to the edge, which streams the call to the bot on this host over AudioSocket and, on a
// hand-off, dials the target back over the trunk (7100 on the test PBX rings agent 101); when the bot
// lets go without one, the fallback number (also 7100).
import { setTimeout as sleep } from 'node:timers/promises';
import { resolve } from 'node:path';
import { freePort, startOnFreePorts } from '@lavin/test-kit';
import { GenericContainer, Wait } from 'testcontainers';
import { amiSecrets, type AmiPbx, type BotPbx } from './pbx.ts';

const IMAGE = 'lavin-voice-edge:test';

export interface VoiceEdge extends AmiPbx {
  stop(): Promise<void>;
}

/** The bot listens on `botPort` of this host (`startBotPbx` has exposed it). */
export async function startVoiceEdge(pbx: BotPbx, botPort: number): Promise<VoiceEdge> {
  const context = resolve(import.meta.dirname, '../../../../infra/compose/voice-edge');
  await GenericContainer.fromDockerfile(context).build(IMAGE, { deleteOnExit: false });
  const secrets = amiSecrets();
  const edge = await startOnFreePorts(async () =>
    new GenericContainer(IMAGE)
      .withNetwork(pbx.network)
      .withNetworkAliases('voice-edge')
      .withEnvironment({
        AMI_EVENTS_SECRET: secrets.events,
        AMI_CONTROL_SECRET: secrets.control,
        PBX_ADDRESS: 'pbx',
        PBX_FALLBACK_EXTENSION: '7100',
        VOICE_BOT_ADDRESS: `host.testcontainers.internal:${botPort}`,
      })
      .withExposedPorts({ container: 5038, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Asterisk Ready/))
      .start(),
  );
  await sleep(3_000); // PJSIP finishes loading just after "Asterisk Ready".
  return {
    pbx: edge,
    secrets,
    contexts: { inbound: 'from-pbx', outbound: 'to-pbx' },
    async stop() {
      await edge.stop();
    },
  };
}
