// Tool actions (T-308): rows of `aiml.tool_action`, their audit entries, and the Core API call they
// stand for. A call runs through `app.inject` with the principal's own Authorization header, so the
// target route authenticates, authorizes and validates it like any client request; the AI module
// never writes the target's tables. Only the user who asked may see, confirm or reject an action.
import type { Access } from '@lavin/authz';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import type { CoreRequest, ToolName } from './tools.ts';

type Status = 'pending' | 'executing' | 'done' | 'failed' | 'rejected';
export interface ActionRow {
  id: string;
  tool: ToolName;
  request: CoreRequest;
  status: Status;
  trace_id: string | null;
  result_status: number | null;
  result: unknown;
  created_at: Date;
  decided_at: Date | null;
}

export const actionView = z.object({
  id: z.guid(),
  tool: z.string(),
  status: z.enum(['pending', 'executing', 'done', 'failed', 'rejected']),
  request: z.object({
    method: z.string(),
    path: z.string(),
    body: z.record(z.string(), z.unknown()),
  }),
  trace_id: z.guid().nullable(),
  result_status: z.int().nullable(),
  result: z.unknown(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
});

export const toView = (row: ActionRow): z.infer<typeof actionView> => ({
  ...row,
  created_at: row.created_at.toISOString(),
  decided_at: row.decided_at?.toISOString() ?? null,
});

const COLUMNS =
  'id, tool, request, status, trace_id, result_status, result, created_at, decided_at';

export interface Caller {
  access: Access;
  correlationId: string;
  /** Audit actor: the user's profile id, or the service account's client id. */
  actor: { type: 'user' | 'service'; id: string };
}

function auditEntry(
  caller: Caller,
  input: { action: string; id: string; outcome: string; changes: Record<string, unknown> },
) {
  const { access, correlationId, actor } = caller;
  return {
    tenant_id: access.tenantId,
    actor_type: actor.type,
    actor_id: actor.id,
    action: input.action,
    entity_type: 'ai_tool_action',
    entity_id: input.id,
    outcome: input.outcome as 'success' | 'denied' | 'error',
    changes: input.changes,
    correlation_id: correlationId,
  };
}

export async function auditTool(
  pool: Pool,
  caller: Caller,
  input: {
    action: string;
    id: string;
    outcome: 'success' | 'denied' | 'error';
    changes: Record<string, unknown>;
  },
) {
  await writeAudit(pool, auditEntry(caller, input));
}

/** Stores a proposed call: `pending` for a high-risk tool, `executing` when it runs at once. */
export async function insertAction(
  pool: Pool,
  caller: Caller,
  input: { id: string; tool: ToolName; request: CoreRequest; traceId: string; status: Status },
) {
  const { access, correlationId } = caller;
  return transaction(pool, async (tx) => {
    const { rows } = await tx.query<ActionRow>(
      `INSERT INTO aiml.tool_action (id, tenant_id, tool, request, status, requested_by, trace_id,
                                     correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
      [
        input.id,
        access.tenantId,
        input.tool,
        input.request,
        input.status,
        access.userId,
        input.traceId,
        correlationId,
      ],
    );
    const changes = { tool: input.tool, status: input.status };
    await writeAudit(
      tx,
      auditEntry(caller, { action: 'ai.tool.propose', id: input.id, outcome: 'success', changes }),
    );
    return rows[0] as ActionRow;
  });
}

const own = (caller: Caller, id: string) => [id, caller.access.tenantId, caller.access.userId];

export async function findAction(pool: Pool, caller: Caller, id: string) {
  const { rows } = await pool.query<ActionRow>(
    `SELECT ${COLUMNS} FROM aiml.tool_action WHERE id = $1 AND tenant_id = $2 AND requested_by = $3`,
    own(caller, id),
  );
  return rows[0] ?? null;
}

/** Moves a pending action of the caller to `to`; null when it is not pending (or not theirs). */
export async function decide(
  pool: Pool,
  caller: Caller,
  input: { id: string; to: 'executing' | 'rejected' },
) {
  const { rows } = await pool.query<ActionRow>(
    `UPDATE aiml.tool_action SET status = $4, decided_by = $3, decided_at = now()
      WHERE id = $1 AND tenant_id = $2 AND requested_by = $3 AND status = 'pending'
      RETURNING ${COLUMNS}`,
    [...own(caller, input.id), input.to],
  );
  return rows[0] ?? null;
}

/** The API itself, to run a Core API request through its routes. */
export type Injector = Pick<FastifyInstance, 'inject' | 'prefix'>;

export interface Principal {
  authorization: string;
  correlationId: string;
}

/** Runs the action's Core API request as the principal and stores the answer (`done`/`failed`). */
export async function execute(
  app: Injector,
  deps: { pool: Pool; caller: Caller; principal: Principal },
  action: ActionRow,
) {
  const response = await app.inject({
    method: action.request.method,
    url: `${app.prefix}${action.request.path}`,
    headers: {
      authorization: deps.principal.authorization,
      'x-correlation-id': deps.principal.correlationId,
      'content-type': 'application/json',
    },
    payload: JSON.stringify(action.request.body),
  });
  const ok = response.statusCode >= 200 && response.statusCode < 300;
  const result = response.body ? (JSON.parse(response.body) as unknown) : null;
  const { rows } = await deps.pool.query<ActionRow>(
    `UPDATE aiml.tool_action SET status = $2, result_status = $3, result = $4
      WHERE id = $1 RETURNING ${COLUMNS}`,
    [action.id, ok ? 'done' : 'failed', response.statusCode, JSON.stringify(result)],
  );
  await auditTool(deps.pool, deps.caller, {
    action: 'ai.tool.execute',
    id: action.id,
    outcome: ok ? 'success' : 'error',
    changes: { tool: action.tool, result_status: response.statusCode },
  });
  return rows[0] as ActionRow;
}
