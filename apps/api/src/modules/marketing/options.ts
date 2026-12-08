import type { Access } from '@lavin/authz';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { AuditStore } from '../audit/index.ts';

export interface MarketingOptions {
  pool: Pool;
  audit: AuditStore;
}

/** The acting user, or null for a principal without a profile (refused by the caller). */
export function actorOf(request: FastifyRequest) {
  const access = request.access as Access;
  return access.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
}
