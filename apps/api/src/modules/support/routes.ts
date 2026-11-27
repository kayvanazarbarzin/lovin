// POST /cases (E2E-02 step 3): the ticket and `case.created.v1` are written in one transaction;
// the complaint process starts from that event (support/handlers.ts), never from this request.
import { createEvent, writeOutbox } from '@lavin/events';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Access } from '@lavin/authz';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';

const SOURCES = [
  'phone',
  'bale',
  'rubika',
  'telegram',
  'email',
  'webchat',
  'manual',
  'api',
] as const;
const body = z.strictObject({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(5000).optional(),
  source: z.enum(SOURCES),
  source_ref: z.string().max(200).optional(),
  crm_contact_id: z.string().max(100).optional(),
  consent_id: z.guid().optional(),
  /** Drives the SLA through the `complaint-severity` decision (T-114); default medium. */
  severity: z.enum(['critical', 'high', 'medium', 'low']).optional(),
});
const created = z.object({ id: z.guid(), number: z.int(), status: z.string() });

type CaseInput = z.infer<typeof body>;
interface Creator {
  access: Access;
  actorId: string;
  correlationId: string;
}

async function insertCase(tx: PoolClient, creator: Creator, input: CaseInput) {
  const { access, actorId } = creator;
  const { rows } = await tx.query<{ id: string; number: string; status: string }>(
    `INSERT INTO care.ticket (tenant_id, title, source, source_ref, crm_contact_id, team_id, assignee_id, severity)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, number, status`,
    [
      access.tenantId,
      input.title,
      input.source,
      input.source_ref ?? null,
      input.crm_contact_id ?? null,
      access.teamIds[0] ?? null,
      actorId,
      input.severity ?? 'medium',
    ],
  );
  return rows[0] as { id: string; number: string; status: string };
}

/** Ticket, audit row and `case.created.v1` in one transaction. */
async function createCase(pool: Pool, creator: Creator, input: CaseInput) {
  const { access, actorId, correlationId } = creator;
  return transaction(pool, async (tx) => {
    const row = await insertCase(tx, creator, input);
    await writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: 'user',
      actor_id: actorId,
      action: 'support.case.create',
      entity_type: 'case',
      entity_id: row.id,
      changes: { status: 'new' },
      outcome: 'success',
      correlation_id: correlationId,
    });
    await writeOutbox(
      tx,
      createEvent({
        tenant_id: access.tenantId,
        event_type: 'case.created.v1',
        schema_version: 1,
        aggregate_type: 'case',
        aggregate_id: row.id,
        aggregate_version: 1,
        correlation_id: correlationId,
        actor: { type: 'user', id: actorId },
        payload: {
          case_id: row.id,
          team_id: access.teamIds[0] ?? null,
          source: input.source,
          severity: input.severity ?? 'medium',
        },
      }),
    );
    return row;
  });
}

export function supportRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const routeSchema = { tags: ['support'], body, response: { 201: created } };
    const config = { permission: 'support.case.create' as const };
    app.post('/cases', { config, schema: routeSchema }, async (request, reply) => {
      const access = request.access;
      const actorId = access?.userId;
      if (!access || !actorId)
        return sendDenied(options.audit, request, reply, {
          status: 403,
          action: 'support.case.create',
        });
      const ticket = await createCase(
        options.pool,
        { access, actorId, correlationId: request.id },
        request.body,
      );
      return reply
        .code(201)
        .send({ id: ticket.id, number: Number(ticket.number), status: ticket.status });
    });
  };
}
