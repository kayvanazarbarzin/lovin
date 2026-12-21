// POST /cti/calls/dial (T-216, ADR-005 §CTI 3): click-to-call from the caller's own extension. The
// API only records the request; the cti-gateway, the only process on the phone network, originates
// it through the connection's control account. One row per (user, Idempotency-Key), so a retried
// request returns the first request and the phone rings once. POST /cti/calls/scheduled (T-520,
// behind `feature.cti.queues`) is the same request with `due_at`: the gateway dials it once then.
// Its booker lists and cancels it through scheduled-calls.ts (T-591).
import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import { QUEUES_FEATURE } from './queues.ts';

const DIAL = 'cti.call.dial';
const NUMBER = /^\+?[0-9*#]{2,32}$/;

const body = z.object({
  to: z
    .string()
    .max(64)
    .transform((value) => normalizePersian(value).replace(/[\s().-]/g, ''))
    .refine((value) => NUMBER.test(value), 'E.164 or extension number'),
  related_type: z.string().min(1).max(64).optional(),
  related_id: z.string().min(1).max(128).optional(),
});
type DialInput = z.infer<typeof body> & { due_at?: Date };
const MAX_AHEAD_MS = 30 * 24 * 3600 * 1000;
const DUE_AT = `to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS due_at`;
const scheduledBody = body.extend({
  at: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .refine((at) => at.getTime() > Date.now() && at.getTime() < Date.now() + MAX_AHEAD_MS, {
      message: 'a future time within 30 days',
    }),
});
const accepted = z.object({
  id: z.guid(),
  status: z.enum(['requested', 'dialing', 'sent', 'failed', 'expired', 'cancelled']),
  due_at: z.string().nullable().optional(),
});
type Accepted = z.infer<typeof accepted>;

type Outcome = { kind: 'accepted'; request: Accepted } | { kind: 'no_extension' | 'key_reused' };

/** The caller's extension on an enabled connection; with several, the first by connection name. */
async function ownExtension(tx: PoolClient, access: Access, userId: string) {
  const { rows } = await tx.query<{ connection_id: string; extension: string }>(
    `SELECT e.connection_id, e.extension FROM call.agent_extension e
       JOIN call.pbx_connection c ON c.id = e.connection_id
      WHERE e.tenant_id = $1 AND e.user_id = $2 AND c.status <> 'disabled'
      ORDER BY c.name, e.extension LIMIT 1`,
    [access.tenantId, userId],
  );
  return rows[0];
}

async function earlierRequest(
  tx: PoolClient,
  scope: unknown[],
  input: DialInput,
): Promise<Outcome> {
  const { rows } = await tx.query<Accepted & { number: string }>(
    `SELECT id, status, number, ${DUE_AT} FROM call.dial_request
      WHERE tenant_id = $1 AND requested_by = $2 AND idempotency_key = $3`,
    scope,
  );
  const row = rows[0];
  if (!row || row.number !== input.to) return { kind: 'key_reused' };
  return { kind: 'accepted', request: { id: row.id, status: row.status, due_at: row.due_at } };
}

/** The new row; none when this user already sent this Idempotency-Key. */
async function insertRequest(tx: PoolClient, values: unknown[], input: DialInput) {
  const { rows } = await tx.query<Accepted>(
    `INSERT INTO call.dial_request (tenant_id, requested_by, idempotency_key, connection_id,
       extension, number, related_type, related_id, due_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (tenant_id, requested_by, idempotency_key) DO NOTHING
     RETURNING id, status, ${DUE_AT}`,
    [...values, input.to, input.related_type, input.related_id, input.due_at ?? null],
  );
  return rows[0];
}

async function requestDial(
  pool: Pool,
  caller: { access: Access; userId: string; key: string; correlationId: string },
  input: DialInput,
): Promise<Outcome> {
  const { access, userId } = caller;
  return transaction(pool, async (tx): Promise<Outcome> => {
    const own = await ownExtension(tx, access, userId);
    if (!own) return { kind: 'no_extension' };
    const scope = [access.tenantId, userId, caller.key];
    const request = await insertRequest(tx, [...scope, own.connection_id, own.extension], input);
    if (!request) return earlierRequest(tx, scope, input);
    await writeAudit(tx, {
      tenant_id: access.tenantId,
      actor_type: 'user',
      actor_id: userId,
      action: DIAL,
      entity_type: 'cti.dial_request',
      entity_id: request.id,
      outcome: 'success',
      changes: { related_type: input.related_type ?? null, related_id: input.related_id ?? null },
      correlation_id: caller.correlationId,
    });
    return { kind: 'accepted', request };
  });
}

async function answer(
  pool: Pool,
  request: FastifyRequest<{ Headers: { 'idempotency-key'?: string | undefined } }>,
  input: DialInput,
) {
  const access = request.access as Access;
  const key = request.headers['idempotency-key'] ?? randomUUID();
  const caller = { access, key, correlationId: request.id };
  return access.userId
    ? requestDial(pool, { ...caller, userId: access.userId }, input)
    : ({ kind: 'no_extension' } as const);
}

function send(request: FastifyRequest, reply: FastifyReply, outcome: Outcome) {
  if (outcome.kind === 'accepted') return reply.code(202).send(outcome.request);
  return outcome.kind === 'no_extension'
    ? sendProblem(request, reply, { status: 409, code: 'NO_EXTENSION' })
    : sendProblem(request, reply, { status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
}

export function dialRoutes(options: { pool: Pool; audit: AuditStore }): FastifyPluginAsyncZod {
  return async (app) => {
    const headers = z.object({ 'idempotency-key': z.string().min(1).max(128).optional() });
    const schema = { tags: ['cti'], headers, body, response: { 202: accepted } };
    app.post('/cti/calls/dial', { config: { permission: DIAL }, schema }, async (request, reply) =>
      send(request, reply, await answer(options.pool, request, request.body)),
    );
    const scheduled = { ...schema, body: scheduledBody };
    const config = { permission: DIAL, feature: QUEUES_FEATURE } as const;
    app.post('/cti/calls/scheduled', { config, schema: scheduled }, async (request, reply) => {
      const { at, ...input } = request.body;
      return send(request, reply, await answer(options.pool, request, { ...input, due_at: at }));
    });
  };
}
