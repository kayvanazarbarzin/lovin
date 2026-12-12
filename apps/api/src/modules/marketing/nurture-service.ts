// Nurture program writes and views (T-514): create (draft + version 1 of the steps, in a unit the
// caller edits), activate / pause, enrol contacts or a segment's current version (active programs
// only); publish a new version of the steps (T-515: running enrolments keep the version they
// started on, new ones get the new one). Every write is audited with
// `marketing.nurture_program.created|updated.v1`.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { segmentContacts } from './segment-audience.ts';
import {
  enroll,
  findProgram,
  NURTURE_TRIGGERS,
  PROGRAM_COLUMNS,
  versionSteps,
  type ProgramRow,
} from './nurture.ts';
import { step, steps } from './nurture-steps.ts';
import { EDIT, json, recordChange, rowAllowed, type Actor } from './records.ts';

export const programCreate = z.strictObject({
  business_unit_id: z.guid(),
  name: z.string().trim().min(1).max(200),
  trigger_event: z.enum(NURTURE_TRIGGERS).nullable().default(null),
  exit_on: z.enum(['deal_won', 'form_submitted']).nullable().default(null),
  topic: z.string().trim().min(1).max(50).nullable().default(null),
  max_per_hour: z.int().min(1).max(100_000).nullable().default(null),
  steps,
});

export const programView = z.object({
  id: z.guid(),
  business_unit_id: z.guid(),
  name: z.string(),
  status: z.enum(['draft', 'active', 'paused']),
  trigger_event: z.string().nullable(),
  exit_on: z.string().nullable(),
  topic: z.string().nullable(),
  max_per_hour: z.int().nullable(),
  current_version: z.int(),
  version: z.int(),
  created_at: z.iso.datetime(),
  steps: z.array(step),
  enrollments: z.object({ active: z.int(), exited: z.int() }),
});

export async function toView(db: Queryable, row: ProgramRow): Promise<z.infer<typeof programView>> {
  const { rows } = await db.query<{ active: number; exited: number }>(
    `SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
            count(*) FILTER (WHERE status = 'exited')::int AS exited
       FROM mktg.nurture_enrollment WHERE program_id = $1`,
    [row.id],
  );
  const { tenant_id: _tenant, ...rest } = row;
  return {
    ...rest,
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    steps: await versionSteps(db, row.id, row.current_version),
    enrollments: rows[0] ?? { active: 0, exited: 0 },
  };
}

const change = (
  row: ProgramRow,
  kind: 'created' | 'updated',
  changes: Record<string, unknown>,
) => ({
  entity: 'nurture_program' as const,
  kind,
  id: row.id,
  version: Number(row.version),
  payload: { program_id: row.id, status: row.status, current_version: row.current_version },
  changes,
});

export async function createProgram(
  tx: ClientBase,
  actor: Actor,
  body: z.infer<typeof programCreate>,
) {
  const unit = {
    permission: EDIT,
    businessUnitId: body.business_unit_id,
    teamId: null,
    ownerId: actor.actorId,
  };
  if (!(await rowAllowed(tx, actor.access, unit))) return null;
  const { rows } = await tx.query<ProgramRow>(
    `INSERT INTO mktg.nurture_program AS p (tenant_id, business_unit_id, name, trigger_event, exit_on,
       topic, max_per_hour, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${PROGRAM_COLUMNS}`,
    [
      actor.access.tenantId,
      body.business_unit_id,
      body.name,
      body.trigger_event,
      body.exit_on,
      body.topic,
      body.max_per_hour,
      actor.actorId,
    ],
  );
  const row = rows[0] as ProgramRow;
  await tx.query(
    `INSERT INTO mktg.nurture_version (program_id, number, tenant_id, steps, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [row.id, row.tenant_id, json(body.steps), actor.actorId],
  );
  await recordChange(tx, actor, change(row, 'created', { status: 'draft' }));
  return row;
}

export async function setStatus(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; status: 'active' | 'paused' },
) {
  const found = await findProgram(tx, actor.access, { id: input.id, permission: EDIT, lock: true });
  if (!found) return null;
  const { rows } = await tx.query<ProgramRow>(
    `UPDATE mktg.nurture_program AS p SET status = $2, updated_at = now(), version = p.version + 1
      WHERE p.id = $1 RETURNING ${PROGRAM_COLUMNS}`,
    [found.id, input.status],
  );
  const row = rows[0] as ProgramRow;
  await recordChange(tx, actor, change(row, 'updated', { status: input.status }));
  return row;
}

export async function enrollInto(
  tx: ClientBase,
  actor: Actor,
  input: {
    id: string;
    contact_ids?: string[] | undefined;
    segment_version_id?: string | undefined;
  },
) {
  const program = await findProgram(tx, actor.access, {
    id: input.id,
    permission: EDIT,
    lock: true,
  });
  if (!program) return null;
  if (program.status !== 'active') return 'not_active' as const;
  let contacts = input.contact_ids ?? [];
  if (input.segment_version_id) {
    const segment = await segmentContacts(tx, actor.access, input.segment_version_id);
    if (!segment) return 'unknown_segment' as const;
    contacts = segment.contactIds;
  }
  return { enrolled: await enroll(tx, program, contacts) };
}

/** A new version of the steps becomes current; enrolments already running keep theirs. */
export async function publishVersion(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; steps: z.infer<typeof steps> },
) {
  const found = await findProgram(tx, actor.access, { id: input.id, permission: EDIT, lock: true });
  if (!found) return null;
  const number = found.current_version + 1;
  await tx.query(
    `INSERT INTO mktg.nurture_version (program_id, number, tenant_id, steps, created_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [found.id, number, found.tenant_id, json(input.steps), actor.actorId],
  );
  const { rows } = await tx.query<ProgramRow>(
    `UPDATE mktg.nurture_program AS p SET current_version = $2, updated_at = now(),
       version = p.version + 1 WHERE p.id = $1 RETURNING ${PROGRAM_COLUMNS}`,
    [found.id, number],
  );
  const row = rows[0] as ProgramRow;
  await recordChange(tx, actor, change(row, 'updated', { current_version: number }));
  return row;
}
