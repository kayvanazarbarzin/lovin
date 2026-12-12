// Event handlers of the support module (E2E-02 steps 4–5), run inbox-deduplicated.
// - case.created.v1 → start BPM-COMPLAINT-01 once (business key = case id), keep the instance id.
// - bpm.timer.fired.v1 for a case → escalate once: status awaiting_supervisor, one
//   notification.requested.v1 to the supervisors' group and an audit row (AT-07).
import { createEvent, writeOutbox, type EventHandler } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { recordGroups } from '../crm/index.ts';

export const COMPLAINT_PROCESS = 'BPM-COMPLAINT-01';
export const SUPERVISORS = 'lavin-support-supervisors';

export interface ProcessStarter {
  start(
    key: string,
    variables: Record<string, unknown>,
    businessKey?: string,
  ): Promise<{ id: string }>;
}

/** The case row locked (closing locks it too), so start and close never interleave. */
async function lockCase(tx: ClientBase, caseId: string, tenantId: string) {
  const { rows } = await tx.query<{
    status: string;
    process_instance_id: string | null;
    crm_contact_id: string | null;
  }>(
    `SELECT status, process_instance_id, crm_contact_id FROM care.ticket
      WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    [caseId, tenantId],
  );
  return rows[0];
}

export function startComplaint(engine: ProcessStarter): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'case.created.v1') return;
    const caseId = String(event.payload['case_id']);
    const current = await lockCase(tx, caseId, event.tenant_id);
    // Closed before its process started: nothing to run.
    if (!current || current.status === 'closed') return;
    const variables = {
      lavinTeamId: event.payload['team_id'] ?? '',
      lavinRelatedType: 'case',
      lavinRelatedId: caseId,
      // Inputs of the `complaint-severity` decision that sets the SLA timer: the severity and the
      // current groups of the contact's account (T-538).
      severity: event.payload['severity'] ?? 'medium',
      customerGroups: current.crm_contact_id
        ? await recordGroups(tx, event.tenant_id, {
            entity: 'contact',
            recordId: current.crm_contact_id,
          })
        : [],
    };
    const instance = await engine.start(COMPLAINT_PROCESS, variables, caseId);
    await tx.query(
      `UPDATE care.ticket SET process_instance_id = $2, version = version + 1,
         status = CASE WHEN status = 'new' THEN 'assigned' ELSE status END
        WHERE id = $1 AND process_instance_id IS NULL`,
      [caseId, instance.id],
    );
  };
}

export interface ProcessCloser {
  tasks(processInstanceId: string): Promise<{ id: string; taskDefinitionKey: string }[]>;
  complete(taskId: string, variables: Record<string, unknown>): Promise<unknown>;
  cancel(processInstanceId: string, reason: string): Promise<boolean>;
}

/**
 * case.closed.v1 → end the complaint instance. When only the customer's confirmation is open the
 * case was resolved, so the instance completes through its `closed` end; otherwise (closed while
 * still handled or supervised) it is cancelled with reason `case_closed`. Re-running finds no open
 * task or an ended instance and does nothing.
 */
export function finishComplaint(engine: ProcessCloser): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'case.closed.v1') return;
    const current = await lockCase(tx, String(event.payload['case_id']), event.tenant_id);
    const instance = current?.process_instance_id;
    if (!instance) return;
    const open = await engine.tasks(instance);
    const [only] = open;
    if (open.length === 1 && only?.taskDefinitionKey === 'confirm') {
      await engine.complete(only.id, { confirmed: true });
      return;
    }
    await engine.cancel(instance, 'case_closed');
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
