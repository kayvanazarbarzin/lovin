// The admin routes of this module act on the whole tenant: the caller's grant of the route's
// permission must be tenant-wide, otherwise an audited 403 (T-346, T-347).
import { grantsOf } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import type { AuditStore } from '../audit/index.ts';
import type { Caller, Refusal } from './record.ts';

export type IamPermission =
  | 'iam.role.manage'
  | 'iam.group.map'
  | 'iam.user.create'
  | 'iam.user.update'
  | 'iam.user.disable'
  | 'iam.session.revoke';

export async function tenantWide(
  audit: AuditStore,
  request: FastifyRequest,
  reply: FastifyReply,
  permission: IamPermission,
): Promise<Caller | null> {
  const access = request.access;
  if (!access) throw new Error('permission guard did not run');
  const wide = grantsOf(access, permission)?.some((grant) => grant.length === 0) ?? false;
  if (!wide || !access.userId) {
    await sendDenied(audit, request, reply, { status: 403, action: permission });
    return null;
  }
  return { access, actorId: access.userId, correlationId: request.id };
}

/** 403s and a missing (or other tenant's) user are denials with an audit row; the rest problems. */
export function sendRefusal(
  audit: AuditStore,
  request: FastifyRequest,
  reply: FastifyReply,
  input: { refusal: Refusal; permission: IamPermission },
) {
  const { refusal, permission } = input;
  if (refusal.status === 403 || refusal.code === 'USER_NOT_FOUND') {
    const status = refusal.status === 403 ? 403 : 404;
    return sendDenied(audit, request, reply, { status, action: permission, code: refusal.code });
  }
  return sendProblem(request, reply, { status: refusal.status, code: refusal.code });
}
