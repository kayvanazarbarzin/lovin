// Shared request helpers of the PBX connection routes (T-219).
import type { Access } from '@lavin/authz';
import type { Kek } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { z } from 'zod';
import { sendDenied } from '../../deny.ts';
import type { AuditStore } from '../audit/index.ts';
import type { Actor } from './connection-changes.ts';
import type { connectionView } from './connection-schema.ts';
import { CONFIGURE, findConnection, type ConnectionRow } from './connections.ts';

export interface ConnectionOptions {
  pool: Pool;
  audit: AuditStore;
  kek: Kek;
  /** How long a gateway-mode test is awaited before 504; default 25 s. */
  testTimeoutMs?: number;
  /** Base URL of a plugin's adapter routes; default its proxy on `lavin-plugin-adapters`. */
  pluginAdapterUrl?: (pluginId: string) => string;
}

export function toView(row: ConnectionRow): z.infer<typeof connectionView> {
  return {
    id: row.id,
    name: row.name,
    driver: row.driver,
    status: row.status,
    host: row.host,
    port: row.port,
    tls: row.tls,
    timezone: row.timezone,
    inbound_contexts: row.inbound_contexts,
    outbound_context: row.outbound_context,
    has_control_account: row.has_control_account,
    plugin_id: row.plugin_id,
    ...(row.plugin_id ? { capabilities: row.capabilities ?? [] } : {}),
    business_unit_id: row.business_unit_id,
    version: row.config_version,
    pending_version: row.pending_version,
  };
}

/** Users only: service principals do not administer PBX connections. */
export function actorOf(request: FastifyRequest): Actor | null {
  const access = request.access as Access;
  return access.userId ? { access, actorId: access.userId, correlationId: request.id } : null;
}

type IdRequest = FastifyRequest<{ Params: { id: string } }>;

/** The connection in configure scope, locked, or a sent (audited) 404. */
export async function lockedConnection(
  options: ConnectionOptions,
  context: { tx: Parameters<typeof findConnection>[0]; request: IdRequest; reply: FastifyReply },
) {
  const { tx, request, reply } = context;
  const access = request.access as Access;
  const id = request.params.id;
  const connection = await findConnection(tx, { access, id, lock: true });
  if (!connection)
    await sendDenied(options.audit, request, reply, { status: 404, action: CONFIGURE });
  return connection;
}
