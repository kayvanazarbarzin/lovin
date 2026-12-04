// Event consumers owned by API modules but run by apps/worker (T-101), so the API process only
// serves HTTP. Each runs inbox-deduplicated through `consume`/`handleOnce`.
import type { EventHandler } from '@lavin/events';
import {
  escalateOnTimer,
  finishComplaint,
  recordCsatReply,
  requestCsat,
  startComplaint,
  type ProcessCloser,
  type ProcessStarter,
} from './modules/support/index.ts';
import { BROADCAST_APPROVED, broadcastFanout } from './modules/broadcasts/index.ts';
import { callFollowUp } from './modules/cti/index.ts';
import { identityResolver, inboxRouter } from './modules/inbox/index.ts';
import { NOTIFICATION_REQUESTED, notificationFanout } from './modules/notify/index.ts';
import { taskProjector } from './modules/tasks/index.ts';

export interface ConsumerDefinition {
  /** Durable consumer name and evnt.inbox dedupe key. */
  consumer: string;
  eventTypes: string[];
  handler: EventHandler;
}

/** Which board receives the user tasks of each process definition key. */
export const PROCESS_BOARDS: Record<string, string> = {
  'BPM-COMPLAINT-01': 'support',
  'BPM-CONTENT-01': 'content',
};

/** Inbound conversations (T-206 routing, T-207 identity resolution) and broadcasts (T-211). */
const INBOX_CONSUMERS: ConsumerDefinition[] = [
  { consumer: 'broadcast-fanout', eventTypes: [BROADCAST_APPROVED], handler: broadcastFanout() },
  { consumer: 'inbox-router', eventTypes: ['message.received.v1'], handler: inboxRouter() },
  {
    consumer: 'identity-resolver',
    eventTypes: ['message.received.v1'],
    handler: identityResolver(),
  },
];

/** Without a BPM engine the starter is left out; the projector and SLA consumers still run. */
export function backgroundConsumers(
  engine: (ProcessStarter & ProcessCloser) | null,
): ConsumerDefinition[] {
  const definitions: ConsumerDefinition[] = [
    {
      consumer: 'task-projector',
      eventTypes: ['bpm.task.created.v1'],
      handler: taskProjector(PROCESS_BOARDS),
    },
    { consumer: 'support-sla', eventTypes: ['bpm.timer.fired.v1'], handler: escalateOnTimer() },
    {
      consumer: 'notify-fanout',
      eventTypes: [NOTIFICATION_REQUESTED],
      handler: notificationFanout(),
    },
    { consumer: 'support-csat', eventTypes: ['case.closed.v1'], handler: requestCsat() },
    { consumer: 'cti-follow-up', eventTypes: ['call.ended.v1'], handler: callFollowUp() },
    ...INBOX_CONSUMERS,
    {
      consumer: 'support-csat-reply',
      eventTypes: ['message.received.v1'],
      handler: recordCsatReply(),
    },
  ];
  if (engine) {
    definitions.push({
      consumer: 'support-starter',
      eventTypes: ['case.created.v1'],
      handler: startComplaint(engine),
    });
    definitions.push({
      consumer: 'support-closer',
      eventTypes: ['case.closed.v1'],
      handler: finishComplaint(engine),
    });
  }
  return definitions;
}
