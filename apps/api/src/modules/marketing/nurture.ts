// Nurture programs (T-514, MKT-011, behind `feature.marketing.nurture`): a program belongs to a
// business unit and is seen and edited with `marketing.campaign.view|edit` in its unit. Created as
// a draft with version 1 of its steps; only an active program enrols. A contact is enrolled at most
// once per program — by hand, from a segment's current version, or by the program's trigger event
// (`lead.created.v1`: the live contact with the lead's phone or e-mail; `deal.won.v1`: the deal's
// contact). Enrolling writes `marketing.nurture.enrolled.v1` in the same transaction.
import { randomUUID } from 'node:crypto';
import { scopeFilter, type Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import { createEvent, writeOutbox, type EventHandler, type Queryable } from '@lavin/events';
import { isFeatureEnabled } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import type { Step } from './nurture-steps.ts';

export const NURTURE_FEATURE = 'feature.marketing.nurture' as const;
export const NURTURE_TRIGGERS = ['lead.created.v1', 'deal.won.v1'] as const;

export interface ProgramRow {
  id: string;
  tenant_id: string;
  business_unit_id: string;
  name: string;
  status: 'draft' | 'active' | 'paused';
  trigger_event: string | null;
  exit_on: string | null;
  topic: string | null;
  max_per_hour: number | null;
  current_version: number;
  created_at: Date;
  version: string;
}

export const PROGRAM_COLUMNS = `p.id, p.tenant_id, p.business_unit_id, p.name, p.status,
  p.trigger_event, p.exit_on, p.topic, p.max_per_hour, p.current_version, p.created_at, p.version`;

export const programScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 'p.tenant_id', businessUnit: 'p.business_unit_id' },
    firstParameter,
  });

export async function findProgram(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = programScope(access, input.permission, 2);
  const { rows } = await db.query<ProgramRow>(
    `SELECT ${PROGRAM_COLUMNS} FROM mktg.nurture_program p WHERE p.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

export async function versionSteps(db: Queryable, programId: string, number: number) {
  const { rows } = await db.query<{ steps: Step[] }>(
    'SELECT steps FROM mktg.nurture_version WHERE program_id = $1 AND number = $2',
    [programId, number],
  );
  return rows[0]?.steps ?? [];
}

/** Enrols the contacts not yet in the program (at its current version); returns how many. */
export async function enroll(tx: ClientBase, program: ProgramRow, contactIds: string[]) {
  const { rows } = await tx.query<{ id: string; crm_contact_id: string }>(
    `INSERT INTO mktg.nurture_enrollment (tenant_id, program_id, version_number, crm_contact_id)
     SELECT $1, $2, $3, c FROM unnest($4::text[]) AS c
     ON CONFLICT (program_id, crm_contact_id) DO NOTHING RETURNING id, crm_contact_id`,
    [program.tenant_id, program.id, program.current_version, [...new Set(contactIds)]],
  );
  for (const row of rows)
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: program.tenant_id,
        event_type: 'marketing.nurture.enrolled.v1',
        schema_version: 1,
        aggregate_type: 'nurture_enrollment',
        aggregate_id: row.id,
        aggregate_version: 1,
        correlation_id: randomUUID(),
        actor: { type: 'system', id: 'nurture' },
        payload: {
          enrollment_id: row.id,
          program_id: program.id,
          version: program.current_version,
        },
      }),
    );
  return rows.length;
}

/** The CRM contact of a trigger event (null when there is none). */
async function contactOf(tx: ClientBase, tenantId: string, event: { type: string; id: string }) {
  const entity = event.type === 'deal.won.v1' ? 'deal' : 'lead';
  const recordId = recordIdOf(tenantId, entity, event.id);
  if (!recordId) return null;
  if (entity === 'deal') {
    const { rows } = await tx.query<{ contact_id: string | null }>(
      `SELECT fields ->> 'contact_id' AS contact_id FROM sale.crm_record
        WHERE tenant_id = $1 AND entity = 'deal' AND record_id = $2`,
      [tenantId, recordId],
    );
    const contact = rows[0]?.contact_id;
    return contact ? recordIdOf(tenantId, 'contact', contact) : null;
  }
  const { rows } = await tx.query<{ record_id: string }>(
    `SELECT c.record_id FROM sale.crm_record l JOIN sale.crm_record c
         ON c.tenant_id = l.tenant_id AND c.entity = 'contact' AND NOT c.deleted
        AND ((nullif(l.fields ->> 'phone', '') IS NOT NULL AND c.fields ->> 'phone' = l.fields ->> 'phone')
          OR (nullif(l.fields ->> 'email', '') IS NOT NULL
              AND lower(c.fields ->> 'email') = lower(l.fields ->> 'email')))
      WHERE l.tenant_id = $1 AND l.entity = 'lead' AND l.record_id = $2
      ORDER BY coalesce(c.created_at, c.changed_at), c.record_id LIMIT 1`,
    [tenantId, recordId],
  );
  return rows[0]?.record_id ?? null;
}

const triggerPayload = z.object({ lead_id: z.string().optional(), deal_id: z.string().optional() });

/** Worker consumer: enrols the event's contact into every active program it triggers. */
export function nurtureEnrollConsumer(): EventHandler {
  return async (event, tx) => {
    if (!(await isFeatureEnabled(tx, event.tenant_id, NURTURE_FEATURE))) return;
    const { rows: programs } = await tx.query<ProgramRow>(
      `SELECT ${PROGRAM_COLUMNS} FROM mktg.nurture_program p
        WHERE p.tenant_id = $1 AND p.status = 'active' AND p.trigger_event = $2`,
      [event.tenant_id, event.event_type],
    );
    if (!programs.length) return;
    const payload = triggerPayload.parse(event.payload);
    const id = payload.deal_id ?? payload.lead_id;
    const contact = id
      ? await contactOf(tx, event.tenant_id, { type: event.event_type, id })
      : null;
    if (!contact) return;
    for (const program of programs) await enroll(tx, program, [contact]);
  };
}

/** A click on a nurture message's tracked link (`/l/<code>?nurture=<enrolment>`). */
export async function recordNurtureClick(db: Queryable, enrollmentId: string) {
  await db.query(
    `INSERT INTO mktg.nurture_event (enrollment_id, tenant_id, kind)
     SELECT id, tenant_id, 'link_clicked' FROM mktg.nurture_enrollment WHERE id = $1`,
    [enrollmentId],
  );
}
