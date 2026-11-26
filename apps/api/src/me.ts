// GET /me — the caller as the token describes them. Teams and effective permissions join in T-011.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { problemSchema } from './problem.ts';

const meSchema = z.object({
  display_name: z.string().optional(),
  locale: z.string(),
  tenant_id: z.guid(),
});

export const meRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/me',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags: ['iam'],
        summary: 'Current user',
        response: { 200: meSchema, 401: problemSchema },
      },
    },
    (request) => {
      const principal = request.principal;
      if (!principal) throw new Error('authentication hook did not run');
      return {
        ...(principal.displayName ? { display_name: principal.displayName } : {}),
        locale: principal.locale ?? 'fa',
        tenant_id: principal.tenantId,
      };
    },
  );
};
