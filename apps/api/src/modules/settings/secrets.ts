// PUT /admin/secrets/{name}: write-only (AT-08). The response carries the fingerprint and rotation
// time; the value is never returned, logged or audited.
import { storeSecret, type Kek } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import * as schema from './schema.ts';
import { tenantWide } from './service.ts';

type App = Parameters<FastifyPluginAsyncZod>[0];
const ROTATE = 'admin.secrets.rotate';

export function secretRoute(app: App, options: { pool: Pool; audit: AuditStore; kek: Kek }) {
  const routeSchema = {
    tags: ['admin'],
    params: schema.nameParams,
    body: schema.secretBody,
    response: { 200: schema.secretResult },
  };
  app.put(
    '/admin/secrets/:name',
    { config: { permission: ROTATE }, schema: routeSchema },
    async (request, reply) => {
      const access = request.access;
      if (!access) throw new Error('permission guard did not run');
      const actorId = access.userId;
      if (!tenantWide(access, ROTATE) || !actorId) {
        return sendDenied(options.audit, request, reply, { status: 403, action: ROTATE });
      }
      const address = { tenantId: access.tenantId, name: request.params.name };
      const stored = await transaction(options.pool, async (tx) => {
        const result = await storeSecret(tx, options.kek, address, request.body.value);
        await writeAudit(tx, {
          tenant_id: access.tenantId,
          actor_type: 'user',
          actor_id: actorId,
          action: ROTATE,
          entity_type: 'secret',
          entity_id: address.name,
          changes: {},
          outcome: 'success',
          correlation_id: request.id,
        });
        return result;
      });
      return { fingerprint: stored.fingerprint, rotated_at: stored.rotated_at.toISOString() };
    },
  );
}
