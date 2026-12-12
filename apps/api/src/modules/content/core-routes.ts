// Brand Core API (T-312): versions of a brand's core. Reading needs `content.brand.view` and
// changing `content.brand.manage`, both within the brand's business unit; a brand out of scope is
// 404 + audit. Approve by the draft's author = 409 SECOND_APPROVER_REQUIRED; a step the version's
// state does not allow = 409 CORE_VERSION_STATE.
import type { Access } from '@lavin/authz';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ClientBase, Pool } from 'pg';
import { z } from 'zod';
import type { AuditStore } from '../audit/index.ts';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { findBrand, MANAGE, VIEW, type Actor } from './brands.ts';
import {
  approveCoreVersion,
  listCoreVersions,
  rollbackCoreVersion,
  saveCoreVersion,
  type CoreStepResult,
  type CoreVersionRow,
} from './core.ts';
import { coreSections } from './core-sections.ts';
import { aiMetaView } from './draft-schema.ts';

interface ContentOptions {
  pool: Pool;
  audit: AuditStore;
}

const tags = ['content'];
const brandParams = z.object({ id: z.guid() });
const versionParams = z.object({ id: z.guid(), versionId: z.guid() });
export const versionView = z.object({
  id: z.guid(),
  brand_id: z.guid(),
  number: z.number().int(),
  status: z.enum(['draft', 'approved', 'retired']),
  sections: z.record(z.string(), z.unknown()),
  restored_from: z.guid().nullable(),
  created_by: z.guid(),
  created_at: z.iso.datetime(),
  approved_by: z.guid().nullable(),
  approved_at: z.iso.datetime().nullable(),
  ai: aiMetaView.nullable(),
});

export const toView = (row: CoreVersionRow) => ({
  ...row,
  created_at: row.created_at.toISOString(),
  approved_at: row.approved_at?.toISOString() ?? null,
});

const PROBLEMS = {
  version_missing: { status: 404, code: 'NOT_FOUND' },
  state: { status: 409, code: 'CORE_VERSION_STATE' },
  same_author: { status: 409, code: 'SECOND_APPROVER_REQUIRED' },
} as const;

async function runStep(
  options: ContentOptions,
  context: { request: FastifyRequest; reply: FastifyReply; status: number },
  step: (tx: ClientBase, actor: Actor) => Promise<CoreStepResult>,
) {
  const { request, reply } = context;
  const access = request.access as Access;
  const actorId = access.userId;
  if (!actorId) return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
  const actor = { access, actorId, correlationId: request.id };
  const result = await transaction(options.pool, (tx) => step(tx, actor));
  if (result.kind === 'missing')
    return sendDenied(options.audit, request, reply, { status: 404, action: MANAGE });
  if (result.kind !== 'done') return sendProblem(request, reply, PROBLEMS[result.kind]);
  return reply.code(context.status).send(toView(result.version));
}

function listRoute(options: ContentOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const schema = {
      tags,
      params: brandParams,
      response: { 200: z.object({ items: z.array(versionView) }) },
    };
    const config = { permission: VIEW } as const;
    app.get('/brands/:id/core/versions', { config, schema }, async (request, reply) => {
      const access = request.access as Access;
      const brand = await findBrand(options.pool, access, {
        id: request.params.id,
        permission: VIEW,
      });
      if (!brand) return sendDenied(options.audit, request, reply, { status: 404, action: VIEW });
      const rows = await listCoreVersions(options.pool, brand.id);
      return { items: rows.map(toView) };
    });
  };
}

function changeRoutes(options: ContentOptions): FastifyPluginAsyncZod {
  return async (app) => {
    const config = { permission: MANAGE } as const;
    const save = { tags, params: brandParams, body: coreSections, response: { 201: versionView } };
    app.post('/brands/:id/core/versions', { config, schema: save }, (request, reply) =>
      runStep(options, { request, reply, status: 201 }, (tx, actor) =>
        saveCoreVersion(tx, actor, { brandId: request.params.id, sections: request.body }),
      ),
    );
    const step = { tags, params: versionParams, response: { 200: versionView } };
    const steps = { approve: approveCoreVersion, rollback: rollbackCoreVersion };
    for (const [name, run] of Object.entries(steps))
      app.post(
        `/brands/:id/core/versions/:versionId/${name}`,
        { config, schema: step },
        (request, reply) =>
          runStep(options, { request, reply, status: 200 }, (tx, actor) =>
            run(tx, actor, { brandId: request.params.id, versionId: request.params.versionId }),
          ),
      );
  };
}

export function coreRoutes(options: ContentOptions): FastifyPluginAsyncZod {
  return async (app) => {
    await app.register(listRoute(options));
    await app.register(changeRoutes(options));
  };
}
