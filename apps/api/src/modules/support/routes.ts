// POST /cases (E2E-02 step 3) through the shared case starter (case-open.ts).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import { caseRoutes } from './case-routes.ts';
import { CASE_SOURCES, openCase, SEVERITIES } from './case-open.ts';
import type { Actor } from './case-service.ts';
import { checkReferences } from './cases.ts';

const body = z.strictObject({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(5000).optional(),
  source: z.enum(CASE_SOURCES),
  source_ref: z.string().max(200).optional(),
  crm_contact_id: z.string().max(100).optional(),
  consent_id: z.guid().optional(),
  /** Drives the SLA through the `complaint-severity` decision (T-114); default medium. */
  severity: z.enum(SEVERITIES).optional(),
});
const created = z.object({ id: z.guid(), number: z.int(), status: z.string() });

type CaseInput = z.infer<typeof body>;

/** Opens the case for the user (their first team, assigned to them); null when the consent is unknown. */
async function createCase(pool: Pool, creator: Actor, input: CaseInput) {
  const { access, actorId, correlationId } = creator;
  return transaction(pool, async (tx) => {
    if (await checkReferences(tx, access.tenantId, { consentId: input.consent_id })) return null;
    return openCase(tx, {
      tenantId: access.tenantId,
      title: input.title,
      source: input.source,
      ...(input.source_ref ? { sourceRef: input.source_ref } : {}),
      ...(input.crm_contact_id ? { crmContactId: input.crm_contact_id } : {}),
      ...(input.consent_id ? { consentId: input.consent_id } : {}),
      ...(input.severity ? { severity: input.severity } : {}),
      teamId: access.teamIds[0] ?? null,
      assigneeId: actorId,
      actor: { type: 'user', id: actorId },
      correlationId,
    });
  });
}

function createRoute(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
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
      if (!ticket) return sendProblem(request, reply, { status: 422, code: 'UNKNOWN_CONSENT' });
      return reply
        .code(201)
        .send({ id: ticket.id, number: Number(ticket.number), status: ticket.status });
    });
  };
}

export function supportRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(createRoute(options));
    await app.register(caseRoutes(options));
  };
}
