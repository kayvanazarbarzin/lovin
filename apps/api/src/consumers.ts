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
import { firstResponder, startReleaseProcess, type AssistDeps } from './modules/ai/index.ts';
import { BROADCAST_APPROVED, broadcastFanout } from './modules/broadcasts/index.ts';
import { brandguardOnReview, REVIEW_CHANGED, startContentReview } from './modules/content/index.ts';
import { CAMPAIGN_UPDATED, startCampaignReview } from './modules/marketing/index.ts';
import { callFollowUp, callSurvey, SURVEY_ANSWERED } from './modules/cti/index.ts';
import { CONVERSATION_UPDATED, identityResolver, inboxRouter } from './modules/inbox/index.ts';
import { NOTIFICATION_REQUESTED, notificationFanout } from './modules/notify/index.ts';
import { taskProjector } from './modules/tasks/index.ts';
import { PLUGIN_EVENTS_CONSUMER, pluginEventIntake } from './modules/plugins/index.ts';
import { PLUGIN_EVENT_TYPES } from '@lavin/contracts';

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
  'BPM-CAMPAIGN-01': 'marketing',
  'BPM-AI-CHANGE-01': 'ai',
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

const aiResponder = (ai: AssistDeps): ConsumerDefinition => ({
  consumer: 'ai-responder',
  eventTypes: [CONVERSATION_UPDATED],
  handler: firstResponder(ai),
});

type Engine = ProcessStarter & ProcessCloser;

/** Consumers that start, complete or cancel engine instances (complaints, content and campaign
 * approval, AI change releases). */
const engineConsumers = (engine: Engine): ConsumerDefinition[] => [
  { consumer: 'support-starter', eventTypes: ['case.created.v1'], handler: startComplaint(engine) },
  { consumer: 'support-closer', eventTypes: ['case.closed.v1'], handler: finishComplaint(engine) },
  {
    consumer: 'content-review-starter',
    eventTypes: [REVIEW_CHANGED],
    handler: startContentReview(engine),
  },
  {
    consumer: 'campaign-review-starter',
    eventTypes: [CAMPAIGN_UPDATED],
    handler: startCampaignReview(engine),
  },
  {
    consumer: 'ai-release-starter',
    eventTypes: ['ai.release.changed.v1'],
    handler: startReleaseProcess(engine),
  },
];

/** Without a BPM engine the starters are left out; the projector and SLA consumers still run. Without
 * the AI gateway (`ai` null) the AI first responder (T-309) is off. */
export function backgroundConsumers(
  engine: Engine | null,
  ai: AssistDeps | null = null,
): ConsumerDefinition[] {
  const definitions: ConsumerDefinition[] = [
    {
      consumer: 'task-projector',
      eventTypes: ['bpm.task.created.v1', 'bpm.task.completed.v1', 'bpm.task.cancelled.v1'],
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
    { consumer: 'cti-survey', eventTypes: [SURVEY_ANSWERED], handler: callSurvey() },
    // T-319: tone check only with the AI gateway; the deterministic checks always run
    {
      consumer: 'content-brandguard',
      eventTypes: [REVIEW_CHANGED],
      handler: brandguardOnReview(ai?.gateway ?? null),
    },
    ...INBOX_CONSUMERS,
    // T-546: events for subscribed plugins, delivered by the worker's plugin-events job
    {
      consumer: PLUGIN_EVENTS_CONSUMER,
      eventTypes: [...PLUGIN_EVENT_TYPES],
      handler: pluginEventIntake(),
    },
    {
      consumer: 'support-csat-reply',
      eventTypes: ['message.received.v1'],
      handler: recordCsatReply(),
    },
  ];
  if (ai) definitions.push(aiResponder(ai));
  if (engine) definitions.push(...engineConsumers(engine));
  return definitions;
}
