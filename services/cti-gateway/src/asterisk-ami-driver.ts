// Asterisk over AMI (ADR-005 §CTI 2–3): events on a persistent read-only session
// (`read=call,agent,cdr,reporting`); call control on short sessions of a separate account with
// `write=originate,agent` (`,call` too for `transfer`, the voice bot's hand-off, T-532), so the
// long-lived connection can never change a call. Queue members
// (T-520) are `PJSIP/<extension>` — the SIP channel driver of Asterisk 20+ (chan_sip is gone).
import type { BackoffOptions } from '@lavin/events';
import { amiOnce, startAmi, type AmiEndpoint } from './ami-client.ts';
import type { AmiMessage } from './ami-protocol.ts';
import { channelOf, toCallEvent, type ChannelSnapshot } from './calls.ts';
import {
  PbxControlUnavailableError,
  type PbxDriver,
  type CallMonitor,
  type PbxEventHandlers,
  type QueueMemberControl,
  type QueueStatus,
} from './driver.ts';

export interface AsteriskAmiConfig {
  events: AmiEndpoint;
  control?: AmiEndpoint | undefined;
  heartbeatMs?: number | undefined;
  backoff?: BackoffOptions | undefined;
  onError?: ((error: unknown) => void) | undefined;
}

function liveChannels(messages: AmiMessage[]): ChannelSnapshot[] {
  return messages
    .filter((message) => message['Event'] === 'CoreShowChannel')
    .map((message) => channelOf(message))
    .filter((channel): channel is ChannelSnapshot => channel !== null);
}

function queues(messages: AmiMessage[]): QueueStatus[] {
  const byName = new Map<string, QueueStatus>();
  for (const message of messages) {
    const name = message['Queue'];
    if (!name) continue;
    const queue = byName.get(name) ?? { queue: name, waiting: 0, members: [] };
    byName.set(name, queue);
    if (message['Event'] === 'QueueParams') queue.waiting = Number(message['Calls'] ?? 0);
    if (message['Event'] === 'QueueMember') {
      queue.members.push({
        name: message['Name'] ?? message['Interface'] ?? message['Location'] ?? '',
        status: message['Status'] ?? '',
        paused: message['Paused'] === '1',
      });
    }
  }
  return [...byName.values()];
}

/** The persistent events session: AMI messages → normalized call events and resync snapshots. */
function subscribe(config: AsteriskAmiConfig, handlers: PbxEventHandlers) {
  return startAmi({
    ...config.events,
    ...(config.heartbeatMs ? { heartbeatMs: config.heartbeatMs } : {}),
    ...(config.onError ? { onError: config.onError } : {}),
    backoff: config.backoff ?? { baseMs: 500, capMs: 30_000 },
    onEvent: async (message) => {
      const event = toCallEvent(message);
      if (event) await handlers.onEvent(event);
    },
    onConnect: async (session) => {
      const messages = await session.request({ Action: 'CoreShowChannels' }, 10_000);
      await handlers.onResync(liveChannels(messages));
    },
    ...(handlers.onState ? { onState: handlers.onState } : {}),
  });
}

/** Call control on a short session of the control account (`write=originate`). */
async function control(config: AsteriskAmiConfig, fields: AmiMessage) {
  if (!config.control) throw new PbxControlUnavailableError();
  await amiOnce(config.control, fields);
}

/** QueueAdd, or QueuePenalty when the interface is already a member (`write=agent`). */
function queueMembers(config: AsteriskAmiConfig): QueueMemberControl {
  return {
    async setMember({ queue, extension, penalty }) {
      const member = { Queue: queue, Interface: `PJSIP/${extension}`, Penalty: String(penalty) };
      try {
        await control(config, { Action: 'QueueAdd', ...member, MemberName: extension });
      } catch (error) {
        if (!(error instanceof Error) || !/already there/i.test(error.message)) throw error;
        await control(config, { Action: 'QueuePenalty', ...member });
      }
    },
    async removeMember({ queue, extension }) {
      try {
        await control(config, {
          Action: 'QueueRemove',
          Queue: queue,
          Interface: `PJSIP/${extension}`,
        });
      } catch (error) {
        if (!(error instanceof Error) || !/not there/i.test(error.message)) throw error;
      }
    },
  };
}

const SPY_OPTIONS = { listen: '', whisper: 'w', barge: 'B' } as const;

/** ChanSpy on the agent's channel from the supervisor's phone: `q` no beep, `E` ends with the call. */
function monitor(config: AsteriskAmiConfig): CallMonitor {
  return ({ extension, agentExtension, mode, context }) =>
    control(config, {
      Action: 'Originate',
      Channel: `Local/${extension}@${context}`,
      Application: 'ChanSpy',
      Data: `PJSIP/${agentExtension},qE${SPY_OPTIONS[mode]}`,
      Async: 'true',
    });
}

export function asteriskAmiDriver(config: AsteriskAmiConfig): PbxDriver {
  let ami: ReturnType<typeof startAmi> | undefined;
  const read = (fields: AmiMessage) =>
    ami ? ami.request(fields, 10_000) : Promise.reject(new Error('PBX events not subscribed'));
  return {
    subscribeEvents(handlers: PbxEventHandlers) {
      if (ami) throw new Error('PBX events already subscribed');
      ami = subscribe(config, handlers);
    },
    originate: ({ extension, number, context, id }) =>
      control(config, {
        Action: 'Originate',
        Channel: `Local/${extension}@${context}`,
        Exten: number,
        Context: context,
        Priority: '1',
        Async: 'true',
        // The first channel's uniqueid is the call's linkedid (T-606).
        ...(id ? { ChannelId: id } : {}),
      }),
    transfer: ({ channel, extension, context }) =>
      control(config, {
        Action: 'Redirect',
        Channel: channel,
        Exten: extension,
        Context: context,
        Priority: '1',
      }),
    hangup: ({ channel }) => control(config, { Action: 'Hangup', Channel: channel }),
    getQueueStatus: async (queue) =>
      queues(await read({ Action: 'QueueStatus', ...(queue ? { Queue: queue } : {}) })),
    async getAgentState({ extension, context }) {
      const [reply] = await read({ Action: 'ExtensionState', Exten: extension, Context: context });
      return { extension, status: reply?.['StatusText'] ?? 'Unknown' };
    },
    health: () => ({ connected: ami?.connected() ?? false, connects: ami?.connects() ?? 0 }),
    stop: async () => ami?.stop(),
    queueMembers: queueMembers(config),
    monitor: monitor(config),
  };
}
