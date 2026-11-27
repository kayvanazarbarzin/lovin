// Event consumers owned by API modules but run by apps/worker (T-101), so the API process only
// serves HTTP. Each runs inbox-deduplicated through `consume`/`handleOnce`.
import type { EventHandler } from '@lavin/events';
import { escalateOnTimer, startComplaint, type ProcessStarter } from './modules/support/index.ts';
import { taskProjector } from './modules/tasks/index.ts';

export interface ConsumerDefinition {
  /** Durable consumer name and evnt.inbox dedupe key. */
  consumer: string;
  eventTypes: string[];
  handler: EventHandler;
}

/** Which board receives the user tasks of each process definition key. */
export const PROCESS_BOARDS: Record<string, string> = {
  lavin_support_complaint: 'support',
  lavin_content_approval: 'content',
};

/** Without a BPM engine the starter is left out; the projector and SLA consumers still run. */
export function backgroundConsumers(engine: ProcessStarter | null): ConsumerDefinition[] {
  const definitions: ConsumerDefinition[] = [
    {
      consumer: 'task-projector',
      eventTypes: ['bpm.task.created.v1'],
      handler: taskProjector(PROCESS_BOARDS),
    },
    { consumer: 'support-sla', eventTypes: ['bpm.timer.fired.v1'], handler: escalateOnTimer() },
  ];
  if (engine) {
    definitions.push({
      consumer: 'support-starter',
      eventTypes: ['case.created.v1'],
      handler: startComplaint(engine),
    });
  }
  return definitions;
}
