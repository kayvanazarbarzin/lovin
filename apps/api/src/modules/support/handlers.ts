// Event handlers of the support module (E2E-02 steps 4–5), run inbox-deduplicated.
// - case.created.v1 → start BPM-COMPLAINT-01 once (business key = case id), keep the instance id.
// - bpm.timer.fired.v1 for a case → escalate once: status awaiting_supervisor, one
//   notification.requested.v1 to the supervisors' group and an audit row (AT-07).
import { createEvent, writeOutbox, type EventHandler } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const COMPLAINT_PROCESS = 'lavin_support_complaint';
export const SUPERVISORS = 'lavin-support-supervisors';

export interface ProcessStarter {
  start(
    key: string,
    variables: Record<string, unknown>,
    businessKey?: string,
  ): Promise<{ id: string }>;
}

export function startComplaint(engine: ProcessStarter): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'case.created.v1') return;
    const caseId = String(event.payload['case_id']);
    const variables = {
      lavinTeamId: event.payload['team_id'] ?? '',
      lavinRelatedType: 'case',
      lavinRelatedId: caseId,
      // Input of the `complaint-severity` decision that sets the SLA timer.
      severity: event.payload['severity'] ?? 'medium',
    };
    const instance = await engine.start(COMPLAINT_PROCESS, variables, caseId);
    await tx.query(
      "UPDATE care.ticket SET process_instance_id = $2, status = 'assigned', version = version + 1 WHERE id = $1 AND process_instance_id IS NULL",
      [caseId, instance.id],
    );
  };
}

async function notifySupervisors(
  tx: ClientBase,
  input: { tenantId: string; caseId: string; correlationId: string; cause: string },
) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: input.tenantId,
      event_type: 'notification.requested.v1',
      schema_version: 1,
      aggregate_type: 'case',
      aggregate_id: input.caseId,
      aggregate_version: 1,
      correlation_id: input.correlationId,
      causation_id: input.cause,
      actor: { type: 'system', id: 'support-sla' },
      payload: {
        to_group: SUPERVISORS,
        case_id: input.caseId,
        reason: 'sla_breach',
        template: 'case.escalated',
      },
    }),
  );
}

export function escalateOnTimer(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'bpm.timer.fired.v1' || event.payload['related_type'] !== 'case')
      return;
    const caseId = String(event.payload['related_id']);
    const { rowCount } = await tx.query(
      `UPDATE care.ticket SET status = 'awaiting_supervisor', version = version + 1
        WHERE id = $1 AND tenant_id = $2 AND status NOT IN ('awaiting_supervisor', 'closed')`,
      [caseId, event.tenant_id],
    );
    if (!rowCount) return;
    const context = {
      tenantId: event.tenant_id,
      caseId,
      correlationId: event.correlation_id,
      cause: event.event_id,
    };
    await notifySupervisors(tx, context);
    await writeAudit(tx, {
      tenant_id: event.tenant_id,
      actor_type: 'system',
      actor_id: 'support-sla',
      action: 'support.case.escalate',
      entity_type: 'case',
      entity_id: caseId,
      changes: { status: 'awaiting_supervisor' },
      outcome: 'success',
      correlation_id: event.correlation_id,
    });
  };
}
