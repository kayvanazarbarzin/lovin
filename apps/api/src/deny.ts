// Audited refusals (backend rules): 403 for a missing permission, 404 for a record outside the
// caller's scope (existence is not revealed). Both write a `denied` audit row.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuditStore } from './modules/audit/index.ts';
import { sendProblem } from './problem.ts';

// The guard runs before route validation: keep only identifier-shaped path values.
const TARGET = /^[a-z0-9_.-]{1,128}$/i;

export async function auditDenial(store: AuditStore, request: FastifyRequest, action: string) {
  const principal = request.principal;
  if (!principal) throw new Error('authentication hook did not run');
  const params = request.params as { id?: unknown; key?: unknown; name?: unknown } | undefined;
  const target = params?.id ?? params?.key ?? params?.name;
  await store.write({
    tenant_id: principal.tenantId,
    actor_type: principal.kind,
    actor_id:
      (principal.kind === 'service' ? principal.clientId : request.access?.userId) ??
      principal.subject,
    action,
    entity_type: action.split('.').slice(0, -1).join('.'),
    entity_id: typeof target === 'string' && TARGET.test(target) ? target : null,
    changes: {},
    outcome: 'denied',
    correlation_id: request.id,
  });
}

/** Refuses with an audit row: `action` is the permission the caller lacked or was refused under. */
export async function sendDenied(
  store: AuditStore,
  request: FastifyRequest,
  reply: FastifyReply,
  refusal: { status: 403 | 404; action: string; code?: string },
) {
  await auditDenial(store, request, refusal.action);
  const code = refusal.code ?? (refusal.status === 403 ? 'AUTHZ_DENIED' : 'NOT_FOUND');
  return sendProblem(request, reply, { status: refusal.status, code });
}
