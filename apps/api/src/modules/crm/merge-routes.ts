// POST /leads/{id}/merge and POST /leads/merges/{id}/rollback (SALE-002, `crm.lead.merge`).
// A lead outside the caller's edit scope is reported as absent (404 + audit).
import type { Access } from '@lavin/authz';
import { CrmConflictError } from '@lavin/crm-adapter';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { toLead } from './lead.ts';
import { mergeLeads } from './merge.ts';
import type { CrmOptions } from './options.ts';
import { rollbackMerge } from './rollback.ts';
import { idParams, mergeBody, mergeResult, rollbackResult } from './schema.ts';

const staleAsMarker = (error: unknown) => {
  if (error instanceof CrmConflictError) return { kind: 'stale' as const };
  throw error;
};

function mergeRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.merge' as const };
    const mergeSchema = {
      tags: ['crm'],
      params: idParams,
      body: mergeBody,
      response: { 200: mergeResult },
    };
    app.post('/leads/:id/merge', { config, schema: mergeSchema }, async (request, reply) => {
      const access = request.access as Access;
      const outcome = await mergeLeads(options, {
        access,
        correlationId: request.id,
        keptId: request.params.id,
        duplicateIds: request.body.duplicate_ids,
        fieldResolution: request.body.field_resolution,
      }).catch(staleAsMarker);
      if (outcome.kind === 'stale')
        return sendProblem(request, reply, { status: 412, code: 'VERSION_CONFLICT' });
      if (outcome.kind === 'not_found')
        return sendDenied(options.audit, request, reply, { status: 404, action: 'crm.lead.merge' });
      if (outcome.kind === 'invalid')
        return sendProblem(request, reply, {
          status: 422,
          code: 'MERGE_INVALID',
          detail: outcome.detail,
        });
      return { merge_id: outcome.mergeId, lead: toLead(access, outcome.lead) };
    });
  };
}

function rollbackRoute(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: 'crm.lead.merge' as const };
    const rollbackSchema = { tags: ['crm'], params: idParams, response: { 200: rollbackResult } };
    app.post(
      '/leads/merges/:id/rollback',
      { config, schema: rollbackSchema },
      async (request, reply) => {
        const access = request.access as Access;
        const mergeId = request.params.id;
        const outcome = await rollbackMerge(options, {
          access,
          correlationId: request.id,
          mergeId,
        });
        if (outcome.kind === 'not_found')
          return sendDenied(options.audit, request, reply, {
            status: 404,
            action: 'crm.lead.merge',
          });
        if (outcome.kind === 'already_rolled_back')
          return sendProblem(request, reply, { status: 409, code: 'MERGE_ROLLED_BACK' });
        return {
          merge_id: mergeId,
          status: 'rolled_back' as const,
          lead: toLead(access, outcome.lead),
        };
      },
    );
  };
}

export function mergeRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(mergeRoute(options));
    await app.register(rollbackRoute(options));
  };
}
