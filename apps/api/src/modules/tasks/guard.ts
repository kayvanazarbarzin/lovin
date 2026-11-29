// Card-level authorization for the card extras (T-117): a card outside the caller's scope for the
// needed permission answers 404 with an audit row, exactly like an unknown id.
import type { Access } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { sendDenied } from '../../deny.ts';
import type { AuditStore } from '../audit/index.ts';
import { scopedTask, type TaskRow } from './repo.ts';

export interface CardDeps {
  pool: Pool;
  audit: AuditStore;
}
export interface Card {
  task: TaskRow;
  access: Access;
  userId: string;
}

/** The card and caller, or null after a 404 has been sent. */
export async function cardOrDeny(
  deps: CardDeps,
  exchange: { request: FastifyRequest; reply: FastifyReply },
  input: { id: string; permission: string },
): Promise<Card | null> {
  const access = exchange.request.access;
  const task = access?.userId ? await scopedTask(deps.pool, access, input) : null;
  if (access?.userId && task) return { task, access, userId: access.userId };
  await sendDenied(deps.audit, exchange.request, exchange.reply, {
    status: 404,
    action: input.permission,
  });
  return null;
}
