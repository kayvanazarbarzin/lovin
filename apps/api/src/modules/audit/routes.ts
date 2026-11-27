import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { READ_AUDIT, type AuditStore } from './repo.ts';
import { auditPage, auditQuery } from './schema.ts';

export function auditRoutes(store: AuditStore): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/audit/events',
      {
        config: { permission: READ_AUDIT },
        schema: { tags: ['audit'], querystring: auditQuery, response: { 200: auditPage } },
      },
      async (request) => {
        if (!request.access) throw new Error('permission guard did not run');
        return store.list(request.access, request.query);
      },
    );
  };
}
