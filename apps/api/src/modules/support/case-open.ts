// The case starter (E2E-02 step 3): ticket, audit row and `case.created.v1` in the caller's
// transaction. POST /cases opens cases for a user; the CTI follow-up (T-217) for a complaint call.
// The complaint process and its SLA timer start from the event (handlers.ts), never from here.
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const CASE_SOURCES = [
  'phone',
  'bale',
  'rubika',
  'telegram',
  'email',
  'webchat',
  'manual',
  'api',
] as const;
export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

export interface NewCase {
  tenantId: string;
  title: string;
  source: (typeof CASE_SOURCES)[number];
  sourceRef?: string;
  crmContactId?: string;
  consentId?: string;
  teamId: string | null;
  assigneeId: string | null;
  severity?: (typeof SEVERITIES)[number];
  actor: { type: 'user' | 'service' | 'system'; id: string };
  correlationId: string;
}

async function insertTicket(tx: ClientBase, input: NewCase) {
  const { rows } = await tx.query<{ id: string; number: string; status: string }>(
    `INSERT INTO care.ticket (tenant_id, title, source, source_ref, crm_contact_id, team_id, assignee_id, severity, consent_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, number, status`,
    [
      input.tenantId,
      input.title,
      input.source,
      input.sourceRef ?? null,
      input.crmContactId ?? null,
      input.teamId,
      input.assigneeId,
      input.severity ?? 'medium',
      input.consentId ?? null,
    ],
  );
  return rows[0] as { id: string; number: string; status: string };
}

export async function openCase(tx: ClientBase, input: NewCase) {
  const row = await insertTicket(tx, input);
  await writeAudit(tx, {
    tenant_id: input.tenantId,
    actor_type: input.actor.type,
    actor_id: input.actor.id,
    action: 'support.case.create',
    entity_type: 'case',
    entity_id: row.id,
    changes: { status: 'new' },
    outcome: 'success',
    correlation_id: input.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: input.tenantId,
      event_type: 'case.created.v1',
      schema_version: 1,
      aggregate_type: 'case',
      aggregate_id: row.id,
      aggregate_version: 1,
      correlation_id: input.correlationId,
      actor: input.actor,
      payload: {
        case_id: row.id,
        team_id: input.teamId,
        source: input.source,
        severity: input.severity ?? 'medium',
      },
    }),
  );
  return row;
}
