// Grandstream UCM `ActiveCallStatus` (WebSocket API, T-530) → the gateway's call events. The UCM
// reports channels, not dial steps: an `unbridge` record adds or updates a channel (uniqueid,
// linkedid, state), its `delete` names only the channel, a `bridge` record joins two channels. So
// the driver keeps the live legs by channel name. A leg whose uniqueid is not its linkedid was
// dialed (its extension comes from `PJSIP/<ext>-…`); it ends `answered` when it goes Up and
// `missed` when it goes before that. Joining a bridge deletes a channel's unbridged record, and
// leaving it re-adds the record (with an empty linkedid): only the delete of a channel outside a
// bridge is its hangup, so a push's bridge records are applied first. The call ends when its
// last leg is deleted.
import { z } from 'zod';
import { e164, type CallEvent, type ChannelSnapshot } from './calls.ts';

/** The context a UCM channel from an inbound trunk reports; such calls are `inbound`. */
export const UCM_INBOUND_CONTEXT = 'from-trunk';

const field = z
  .union([z.string(), z.number()])
  .nullable()
  .optional()
  .transform((value) => (value === null || value === undefined ? undefined : String(value)));

const recordSchema = z.looseObject({
  action: z.string(),
  chantype: field,
  channel: field,
  channel1: field,
  channel2: field,
  uniqueid: field,
  linkedid: field,
  state: field,
  callernum: field,
  connectednum: field,
  inbound_trunk_name: field,
});
export type UcmChannelRecord = z.infer<typeof recordSchema>;

const notifySchema = z.looseObject({
  action: z.literal('notify'),
  eventname: z.literal('ActiveCallStatus'),
  eventbody: z.array(z.unknown()),
});

interface Leg extends ChannelSnapshot {
  dialed: boolean;
  inBridge: boolean;
}
/** Live legs by channel name. */
export type UcmLegs = Map<string, Leg>;

const isBridge = (record: UcmChannelRecord) => record.chantype === 'bridge';

/** The channel records of an `ActiveCallStatus` push, bridge records first; anything else
 * (responses, other events, malformed records) gives none. */
export function notifyRecords(raw: unknown): UcmChannelRecord[] {
  const message = (raw as { message?: unknown } | null)?.message;
  const pushes = Array.isArray(message) ? message : [message];
  const records = pushes.flatMap((push) => {
    const notify = notifySchema.safeParse(push);
    if (!notify.success) return [];
    return notify.data.eventbody.flatMap((body) => {
      const record = recordSchema.safeParse(body);
      return record.success ? [record.data] : [];
    });
  });
  return [...records.filter(isBridge), ...records.filter((record) => !isBridge(record))];
}

/** `PJSIP/101-0000002a` → `101`; a trunk channel names no extension. */
function extensionOf(channel: string): string | null {
  return /^[A-Z]+\/(\d+)-[0-9a-f]+$/i.exec(channel)?.[1] ?? null;
}

function snapshot(leg: Leg): ChannelSnapshot {
  const { dialed: _dialed, inBridge: _inBridge, ...channel } = leg;
  return channel;
}

function answered(leg: Leg, at: Date): CallEvent[] {
  const key = { uniqueid: leg.uniqueid, linkedid: leg.linkedid, at };
  const answer: CallEvent = { kind: 'answered', ...key };
  return leg.dialed ? [{ kind: 'dialEnd', ...key, disposition: 'answered' }, answer] : [answer];
}

function started(legs: UcmLegs, record: UcmChannelRecord, at: Date): CallEvent[] {
  const { uniqueid, linkedid, channel } = record;
  if (!uniqueid || !linkedid || !channel) return [];
  const connected = record.connectednum;
  const leg: Leg = {
    uniqueid,
    linkedid,
    channel,
    callerNumber: e164(record.callernum),
    exten: connected && connected !== 's' ? connected : null,
    context: record.inbound_trunk_name ? UCM_INBOUND_CONTEXT : null,
    up: record.state === 'Up',
    at,
    dialed: uniqueid !== linkedid,
    inBridge: false,
  };
  legs.set(channel, leg);
  const events: CallEvent[] = [{ kind: 'channel', channel: snapshot(leg) }];
  if (leg.dialed) {
    events.push({ kind: 'dial', uniqueid, linkedid, extension: extensionOf(channel), at });
  }
  return leg.up ? [...events, ...answered(leg, at)] : events;
}

function ended(legs: UcmLegs, channel: string, at: Date): CallEvent[] {
  const leg = legs.get(channel);
  if (!leg || leg.inBridge) return [];
  legs.delete(channel);
  const key = { uniqueid: leg.uniqueid, linkedid: leg.linkedid, at };
  const events: CallEvent[] = [];
  if (leg.dialed && !leg.up) events.push({ kind: 'dialEnd', ...key, disposition: 'missed' });
  events.push({ kind: 'hangup', ...key });
  const open = [...legs.values()].some((other) => other.linkedid === leg.linkedid);
  return open ? events : [...events, { kind: 'callEnd', linkedid: leg.linkedid, at }];
}

/** A bridge `add` names channel1/channel2, its `delete` channel/channel2. */
function bridge(legs: UcmLegs, record: UcmChannelRecord, at: Date): CallEvent[] {
  const joined = record.action === 'add';
  const names = [record.channel, record.channel1, record.channel2];
  return names.flatMap((name): CallEvent[] => {
    const leg = name ? legs.get(name) : undefined;
    if (!leg) return [];
    leg.inBridge = joined;
    return joined ? [{ kind: 'bridged', uniqueid: leg.uniqueid, linkedid: leg.linkedid, at }] : [];
  });
}

/** Applies one channel record to the live legs and returns its call events, in order. */
export function ucmCallEvents(legs: UcmLegs, record: UcmChannelRecord, at = new Date()) {
  if (isBridge(record))
    return record.action === 'add' || record.action === 'delete' ? bridge(legs, record, at) : [];
  const channel = record.channel;
  if (!channel) return [];
  if (record.action === 'delete') return ended(legs, channel, at);
  if (record.action !== 'add' && record.action !== 'update') return [];
  const leg = legs.get(channel);
  if (!leg) return started(legs, record, at);
  if (record.state !== 'Up' || leg.up) return [];
  leg.up = true;
  return answered(leg, at);
}

export interface UcmLiveChannels {
  bridged: ReadonlySet<string>;
  unbridged: ReadonlySet<string>;
}

/** After a (re)connect: the UCM lists name channels only (no linkedid), so the live calls are the
 * legs already seen that are still listed. Gone legs are dropped (reconcile ends their calls); a
 * channel that started while disconnected joins with its next update. */
export function ucmResync(legs: UcmLegs, live: UcmLiveChannels): ChannelSnapshot[] {
  for (const [name, leg] of [...legs]) {
    if (!live.bridged.has(name) && !live.unbridged.has(name)) legs.delete(name);
    else leg.inBridge = live.bridged.has(name);
  }
  return [...legs.values()].map(snapshot);
}
