// Wire format of a PBX plugin (T-548, docs/api/plugin-adapter.yaml): snake_case JSON with ISO
// instants, validated here and mapped to the gateway's own CallEvent / ChannelSnapshot, so the call
// store sees a plugin exactly like the AMI driver (caller numbers normalised to E.164 the same way).
// Unknown fields are dropped; anything malformed fails the whole answer, and the driver reconnects
// and resyncs.
import { z } from 'zod';
import { e164, type CallEvent, type ChannelSnapshot } from './calls.ts';

const id = z.string().min(1).max(150);
const at = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const optionalText = (max: number) => z.string().max(max).nullable().default(null);

const channelSchema = z
  .object({
    uniqueid: id,
    linkedid: id,
    channel: z.string().min(1).max(200),
    caller_number: optionalText(40),
    exten: optionalText(40),
    context: optionalText(80),
    up: z.boolean(),
    at,
  })
  .transform((wire): ChannelSnapshot => ({
    uniqueid: wire.uniqueid,
    linkedid: wire.linkedid,
    channel: wire.channel,
    callerNumber: e164(wire.caller_number ?? undefined),
    exten: wire.exten,
    context: wire.context,
    up: wire.up,
    at: wire.at,
  }));

const leg = { uniqueid: id, linkedid: id, at };
const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('channel'), channel: channelSchema }),
  z.object({ kind: z.literal('answered'), ...leg }),
  z.object({ kind: z.literal('hangup'), ...leg }),
  z.object({ kind: z.literal('bridged'), ...leg }),
  z.object({ kind: z.literal('dial'), ...leg, extension: z.string().max(40).nullable() }),
  z.object({
    kind: z.literal('dial_end'),
    ...leg,
    disposition: z.enum(['answered', 'missed', 'busy', 'failed']),
  }),
  z.object({ kind: z.literal('queued'), linkedid: id, queue: z.string().min(1).max(80) }),
  z.object({ kind: z.literal('call_end'), linkedid: id, at }),
  z.object({ kind: z.literal('survey'), linkedid: id, score: z.int().min(1).max(5), at }),
]);

function toCallEvent(event: z.infer<typeof eventSchema>): CallEvent {
  if (event.kind === 'dial_end') return { ...event, kind: 'dialEnd' };
  if (event.kind === 'call_end') return { ...event, kind: 'callEnd' };
  return event;
}

const cursor = z.string().max(200);

export const healthSchema = z.object({ up: z.boolean(), detail: z.string().max(500).optional() });
export const capabilitiesSchema = z.object({ pbx: z.array(z.string()).max(20).default([]) });
export const snapshotSchema = z.object({ cursor, channels: z.array(channelSchema).max(5000) });
export const eventsSchema = z.object({
  cursor,
  events: z.array(eventSchema.transform(toCallEvent)).max(500),
});
export const queuesSchema = z.object({
  queues: z
    .array(
      z.object({
        queue: z.string().max(80),
        waiting: z.int().min(0),
        members: z
          .array(
            z.object({
              name: z.string().max(200),
              status: z.string().max(40),
              paused: z.boolean(),
            }),
          )
          .max(500),
      }),
    )
    .max(500),
});
export const agentSchema = z.object({ extension: z.string().max(40), status: z.string().max(40) });
